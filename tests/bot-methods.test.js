import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { BotApi } from '../src/index.js';
import { botApi } from '../src/bot-context.js';
import { isolatedJournal } from './fixtures/durability.js';

it('checks native bot identity without removing raw provider access', async () => {
  const rows = JSON.parse(await readFile('contracts/bot-wire.json', 'utf8'));
  let response = rows[3];
  const api = new BotApi({
    token: '1:fixture',
    durability: isolatedJournal(),
    fetch: async (url) => {
      assert.equal(url, 'https://api.telegram.org/bot1:fixture/getMe');
      return new Response(JSON.stringify(response));
    },
  });
  assert.deepEqual(await api.whoAmI(), response.result);
  assert.deepEqual(await api.methods.getMe(), response.result);
  for (response of [
    ...rows.slice(5),
    { ok: true, result: {} },
    { ok: true, result: { ID: 1, IS_BOT: true } },
  ]) {
    await assert.rejects(api.methods.getMe(), /Invalid bot identity/);
    await assert.rejects(api.whoAmI(), /Invalid bot identity/);
    assert.deepEqual(await api.getMe(), response.result);
  }
});

it('dispatches every 10.5 binding and checks required fields before sending', async () => {
  const rows = (await readFile('contracts/bot-methods.lino', 'utf8'))
    .trim()
    .split('\n')
    .slice(1);
  assert.equal(rows.length, 194);
  const object = {
    id: 1,
    is_bot: true,
    chat: { id: 1 },
    message_id: 7,
    text: '🙂',
    opaque: '9007199254740993',
    label: '🙂',
  };
  const responses = [null, true, 0, 'value', object, [object], true, object];
  let response;
  const sent = [];
  const api = new BotApi({
    token: '1:fixture',
    durability: isolatedJournal(),
    fetch: async (url, init) => {
      sent.push([url, init.method, JSON.parse(init.body)]);
      return new Response(JSON.stringify({ ok: true, result: response }));
    },
  });
  const receipts = JSON.parse(
    await readFile('contracts/outgoing.json', 'utf8')
  );
  receipts.push(...JSON.parse(await readFile('contracts/lookup.json', 'utf8')));
  receipts.push(
    ...JSON.parse(await readFile('contracts/mutations.json', 'utf8'))
  );
  for (const line of rows) {
    const [name, kind, ...required] = line.trim().split(' ');
    const payload = {
      extension: false,
      ...(kind === '6' ? { inline_message_id: 'a' } : {}),
      ...Object.fromEntries(required.map((key) => [key, '🙂'])),
      ...(kind === '7' ? { chat_id: '1' } : {}),
    };
    const sample = receipts.find(
      ([method, , , status]) => name === method && status === 'ok'
    );
    if (sample) {
      Object.assign(payload, sample[1]);
    }
    const result = sample
      ? sample[2]
      : name === 'sendChecklist'
        ? { ...responses[kind], business_connection_id: '🙂' }
        : responses[kind];
    for (const key of required) {
      await assert.rejects(
        api.methods[name]({ ...payload, [key]: null }),
        TypeError
      );
      const partial = { ...payload };
      delete partial[key];
      await assert.rejects(api.methods[name](partial), TypeError);
    }
    response = result;
    assert.deepEqual(await api.methods[name](payload), response, name);
    assert.deepEqual(sent.splice(0), [
      [`https://api.telegram.org/bot1:fixture/${name}`, 'POST', payload],
    ]);
    response = false;
    await assert.rejects(api.methods[name](payload), {
      type: 'INVALID_RESPONSE',
    });
    assert.equal(sent.splice(0).length, 1);
  }
  await assert.rejects(api.methods.sendMessage({ text: '🙂' }), TypeError);
  assert.equal(sent.length, 0);
  assert.equal(api.methods.futureExtension, undefined);
  assert.equal(await api.callApi('futureExtension'), false);
  await assert.rejects(
    api.methods.getMe({}, { signal: globalThis.AbortSignal.abort() })
  );
  assert.equal(sent.length, 1);
});

it('checks named results through the selected native or adapter syntax', async () => {
  for (const style of ['grammy', 'telegraf']) {
    const message = { chat: { id: 1 }, message_id: 7, text: 'a' };
    const results = [[{}, null], true, message, false, 1.2];
    const api = botApi({ callApi: async () => results.shift() }, style);
    await assert.rejects(api.methods.getUpdates(), {
      type: 'INVALID_RESPONSE',
    });
    assert.equal(
      await api.methods.editMessageText({ inline_message_id: 'a', text: 'a' }),
      true
    );
    assert.deepEqual(
      await api.methods.editMessageText({
        chat_id: 1,
        message_id: 7,
        text: 'a',
      }),
      message
    );
    await assert.rejects(
      api.methods.editMessageText({ inline_message_id: 'a', text: 'a' }),
      {
        type: 'INVALID_RESPONSE',
      }
    );
    await assert.rejects(api.methods.getChatMemberCount({ chat_id: 1 }), {
      type: 'INVALID_RESPONSE',
    });
  }
});

it('uploads opaque bytes through named calls and nested media references', async () => {
  const rows = JSON.parse(await readFile('contracts/upload.json', 'utf8'));
  assert.equal(rows.length, 3);
  for (const [name, fields, key, filename, result] of rows) {
    let body;
    const client = new BotApi({
      token: '1:fixture',
      durability: isolatedJournal(),
      fetch: async (url, init) => {
        body = init.body;
        return new Response(JSON.stringify({ ok: true, result }));
      },
    });
    const data = new Uint8Array([0, 255, 13, 10]);
    const file = { data, filename };
    const params = fields.media
      ? {
          ...fields,
          media: fields.media.map((entry, index) =>
            index ? entry : { ...entry, media: file }
          ),
        }
      : { ...fields, [key]: file };
    assert.deepEqual(await client.methods[name](params), result);
    const part = body.get('file0');
    assert.equal(part.name, filename);
    assert.deepEqual(new Uint8Array(await part.arrayBuffer()), data);
    if (!fields.media) {
      assert.equal(body.get(key), 'attach://file0');
    }
    for (const [field, value] of Object.entries(fields)) {
      assert.equal(
        body.get(field),
        typeof value === 'string' ? value : JSON.stringify(value)
      );
    }
  }
});

it('checks addressed sendMessage receipts across named call styles', async () => {
  const rows = JSON.parse(await readFile('contracts/send.json', 'utf8'));
  assert.equal(rows.length, 35);
  for (const [params, result, valid] of rows) {
    const native = new BotApi({
      token: '1:fixture',
      durability: false,
      fetch: async () => new Response(JSON.stringify({ ok: true, result })),
    });
    for (const client of [
      native,
      ...['grammy', 'telegraf'].map((style) =>
        botApi({ callApi: async () => result }, style)
      ),
    ]) {
      const operation = client.methods.sendMessage(params);
      if (valid) {
        assert.deepEqual(await operation, result);
      } else {
        await assert.rejects(operation, { type: 'INVALID_RESPONSE' });
      }
    }
  }
});

it('binds edits and outgoing messages to the requested destination', async () => {
  const cases = JSON.parse(await readFile('contracts/edit.json', 'utf8'));
  assert.equal(cases.length, 22);
  const outgoing = JSON.parse(
    await readFile('contracts/outgoing.json', 'utf8')
  );
  assert.equal(outgoing.length, 78);
  const lookups = JSON.parse(await readFile('contracts/lookup.json', 'utf8'));
  assert.equal(lookups.length, 19);
  const mutations = JSON.parse(
    await readFile('contracts/mutations.json', 'utf8')
  );
  assert.equal(mutations.length, 158);
  lookups.push(...mutations);
  for (const [name, params, result, status] of [
    ...cases,
    ...outgoing,
    ...lookups,
  ]) {
    let calls = 0;
    const client = new BotApi({
      token: '1:fixture',
      durability: false,
      fetch: async () => {
        calls++;
        return new Response(JSON.stringify({ ok: true, result }));
      },
    });
    const task = client.methods[name](params);
    if (status === 'ok') {
      assert.deepEqual(await task, result);
    } else if (status === 'invalid') {
      await assert.rejects(task, TypeError);
    } else {
      await assert.rejects(task, { type: 'INVALID_RESPONSE' });
    }
    assert.equal(calls, status === 'invalid' ? 0 : 1, name);
  }
});

it('keeps the requested reply target when a transport mutates its copy', async () => {
  const reply = { message_id: 4 };
  const api = botApi(
    {
      callApi: async (_, params) => {
        params.reply_parameters.message_id = 3;
        return {
          message_id: 7,
          text: 'a',
          chat: { id: 1 },
          reply_to_message: { message_id: 3, chat: { id: 1 } },
        };
      },
    },
    'grammy'
  );
  await assert.rejects(
    api.methods.sendMessage({ chat_id: 1, text: 'a', reply_parameters: reply }),
    { type: 'INVALID_RESPONSE' }
  );
  assert.equal(reply.message_id, 4);
});
