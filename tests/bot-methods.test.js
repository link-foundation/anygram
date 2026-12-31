import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { BotApi } from '../src/index.js';
import { botApi } from '../src/bot-context.js';
import { isolatedJournal } from './fixtures/durability.js';

it('dispatches every 10.5 binding and checks required fields before sending', async () => {
  const rows = (await readFile('contracts/bot-methods.lino', 'utf8'))
    .trim()
    .split('\n')
    .slice(1);
  assert.equal(rows.length, 194);
  const object = { opaque: '9007199254740993', label: '🙂' };
  const responses = [null, true, 0, 'value', object, [object], true];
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
  for (const line of rows) {
    const [name, kind, ...required] = line.trim().split(' ');
    const payload = {
      extension: false,
      ...Object.fromEntries(required.map((key) => [key, '🙂'])),
    };
    for (const key of required) {
      await assert.rejects(
        api.methods[name]({ ...payload, [key]: null }),
        TypeError
      );
      const partial = { ...payload };
      delete partial[key];
      await assert.rejects(api.methods[name](partial), TypeError);
    }
    response = responses[kind];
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
  assert.equal(api.methods.futureExtension, undefined);
  assert.equal(await api.callApi('futureExtension'), false);
  await assert.rejects(
    api.methods.getMe({}, { signal: globalThis.AbortSignal.abort() })
  );
  assert.equal(sent.length, 1);
});

it('checks named results through the selected native or adapter syntax', async () => {
  for (const style of ['grammy', 'telegraf']) {
    const results = [[{}, null], true, {}, false, 1.2];
    const api = botApi({ callApi: async () => results.shift() }, style);
    await assert.rejects(api.methods.getUpdates(), {
      type: 'INVALID_RESPONSE',
    });
    assert.equal(await api.methods.editMessageText(), true);
    assert.deepEqual(await api.methods.editMessageText(), {});
    await assert.rejects(api.methods.editMessageText(), {
      type: 'INVALID_RESPONSE',
    });
    await assert.rejects(api.methods.getChatMemberCount({ chat_id: 1 }), {
      type: 'INVALID_RESPONSE',
    });
  }
});
