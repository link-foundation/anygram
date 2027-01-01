import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Bot, createClient } from '../src/index.js';
import { namedUploads } from './fixtures/named-uploads.js';
import { uploadServer } from './fixtures/bot-upload-server.js';
import {
  botBackends,
  selectedBotClient,
  botRequestFields,
} from './fixtures/bot-client.js';

const token = '12345:abcdefghijklmnopqrstuvwxyz_123456';
const read = (name) => readFile(`contracts/${name}`, 'utf8');
const corpus = async (name) => JSON.parse(await read(name));

async function exercise(backend, check) {
  let result;
  const server = await uploadServer({ result: () => result });
  try {
    const api = await selectedBotClient(backend, server.root, token);
    const bot = new Bot(token, { api, durability: false });
    const methods = bot.api.methods;
    await check(async (name, params, response, status = 'ok') => {
      result = response;
      const original = globalThis.structuredClone(params);
      const task = methods[name](params);
      if (status === 'invalid') {
        await assert.rejects(task, TypeError);
        assert.equal(server.requests.length, 0, name);
        return;
      }
      if (status === 'ok') {
        assert.deepEqual(await task, result, name);
      } else {
        await assert.rejects(task, { type: 'INVALID_RESPONSE' });
      }
      assert.deepEqual(params, original, name);
      assert.equal(server.requests.length, 1, name);
      const request = server.requests.shift();
      assert.equal(request.url.split('/').at(-1), name);
      const fields = request.body.length
        ? botRequestFields(request, original)
        : {};
      assert.deepEqual(fields, original, name);
    });
  } finally {
    await server.close();
  }
}

async function dispatch(call) {
  const rows = (await read('bot-methods.lino')).trim().split(/\r?\n/).slice(1);
  assert.equal(rows.length, 194);
  const message = {
    id: 1,
    is_bot: true,
    chat: { id: 1 },
    message_id: 7,
    text: '🙂',
    extension: false,
  };
  const responses = [null, true, 0, 'value', message, [message], true, message];
  const receipts = JSON.parse(
    await readFile('contracts/outgoing.json', 'utf8')
  );
  receipts.push(...JSON.parse(await readFile('contracts/lookup.json', 'utf8')));
  receipts.push(
    ...JSON.parse(await readFile('contracts/mutations.json', 'utf8'))
  );
  for (const line of rows) {
    const [name, kind, ...required] = line.trim().split(' ');
    const params = Object.fromEntries(required.map((key) => [key, '🙂']));
    if (kind === '7') {
      params.chat_id = 1;
    }
    if (kind === '6') {
      params.inline_message_id = 'opaque';
    }
    const sample = receipts.find(
      ([method, , , status]) => name === method && status === 'ok'
    );
    if (sample) {
      Object.assign(params, sample[1]);
    }
    const result = sample
      ? sample[2]
      : name === 'sendChecklist'
        ? { ...responses[kind], business_connection_id: '🙂' }
        : responses[kind];
    for (const key of required) {
      const partial = { ...params };
      delete partial[key];
      await call(name, partial, null, 'invalid');
    }
    await call(name, params, result);
    await call(name, params, false, 'uncertain');
  }
}

async function receipts(call) {
  const wire = await corpus('bot-wire.json');
  await call('getMe', {}, wire[3].result);
  for (const row of wire.slice(5)) {
    await call('getMe', {}, row.result, 'uncertain');
  }
  const sends = await corpus('send.json');
  const edits = await corpus('edit.json');
  assert.equal(sends.length, 35);
  assert.equal(edits.length, 22);
  for (const [params, result, valid] of sends) {
    await call('sendMessage', params, result, valid ? 'ok' : 'uncertain');
  }
  const outgoing = await corpus('outgoing.json');
  assert.equal(outgoing.length, 78);
  const lookups = JSON.parse(await readFile('contracts/lookup.json', 'utf8'));
  assert.equal(lookups.length, 19);
  const mutations = JSON.parse(
    await readFile('contracts/mutations.json', 'utf8')
  );
  assert.equal(mutations.length, 158);
  lookups.push(...mutations);
  for (const row of [...edits, ...outgoing, ...lookups]) {
    await call(...row);
  }
}

for (const backend of [
  'gramio',
  'wrappergram',
  'grammy',
  'telegraf',
  'node-telegram-bot-api',
]) {
  it(`dispatches all named operations through ${backend} HTTP`, () =>
    exercise(backend, dispatch));
  it(`checks named identity, sends and edits through ${backend} HTTP`, () =>
    exercise(backend, receipts));
}

// Telegraf's release and pinned upstream builds use the same fixtures in
// experiments/telegraf-named.mjs on their respective supported runtimes.
for (const backend of [
  'gramio',
  'wrappergram',
  'grammy',
  'node-telegram-bot-api',
]) {
  it(`sends shared named multipart cases through ${backend} HTTP`, () =>
    namedUploads(
      (root, key) => selectedBotClient(backend, root, key),
      backend
    ));
}

for (const backend of ['wrappergram', 'gramio']) {
  it(`preserves ${backend} migration errors and rejects suppression without resending`, async () => {
    const server = await uploadServer({
      envelope: () => ({
        ok: false,
        error_code: 400,
        description: 'group migrated',
        parameters: { migrate_to_chat_id: -1001234567890 },
      }),
    });
    try {
      const client = await selectedBotClient(backend, server.root, token);
      const fields = { chat_id: 17, text: 'one' };
      await assert.rejects(client.callBotApi('sendMessage', fields), {
        type: 'BOT_API_ERROR',
        method: 'sendMessage',
        code: 400,
        migrateTo: -1001234567890,
      });
      await assert.rejects(
        client.callBotApi('sendMessage', { ...fields, suppress: true }),
        /error suppression/
      );
      assert.equal(server.requests.length, 1);
      assert.deepEqual(botRequestFields(server.requests[0]), fields);
    } finally {
      await server.close();
    }
  });
}

for (const backend of botBackends) {
  it(`checks redirect protection for ${backend}`, async () => {
    const server = await uploadServer({ redirect: 307 });
    try {
      if (backend === 'telegraf' && globalThis.Bun) {
        // Bun's built-in node-fetch never requests an agent for a second hop.
        // 4.16.3 must reject an explicitly required fetch hook before writing.
        const legacy = await createClient({
          token,
          backend,
          native: false,
          libraries: [backend],
          durability: false,
          clientOptions: {
            telegram: { apiRoot: server.root, fetch: globalThis.fetch },
          },
        });
        await assert.rejects(
          legacy.callBotApi('sendMessage', { chat_id: 17, text: 'one' }),
          { name: 'UnsupportedError', operation: 'Telegraf fetch hook' }
        );
        assert.equal(server.requests.length, 0);
        return;
      }
      const client = await selectedBotClient(backend, server.root, token);
      const operation = client.callBotApi('sendMessage', {
        chat_id: 17,
        text: 'one',
      });
      await assert.rejects(operation);
      assert.equal(server.requests.length, 1);
      assert.match(server.requests[0].url, /\/sendMessage$/);
    } finally {
      await server.close();
    }
  });
}
