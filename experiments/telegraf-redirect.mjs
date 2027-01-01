// Test an isolated upstream build with the SDK's custom fetch hook.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { Anygram, createAdapter } from '../src/index.js';
import { uploadServer } from '../tests/fixtures/bot-upload-server.js';

const { Telegram } = await import(pathToFileURL(resolve(process.argv[2])).href);
const token = '123:fixture';
const params = { chat_id: 17, text: 'one' };
const server = await uploadServer({ redirect: 307 });
try {
  const redirects = [];
  const telegram = new Telegram(token, {
    apiRoot: server.root,
    fetch(url, init) {
      redirects.push(init.redirect);
      return globalThis.fetch(url, init);
    },
  });
  const client = new Anygram({
    durability: false,
    adapters: [createAdapter('telegraf', { telegram }, { timeout: 3000 })],
  });
  await assert.rejects(client.callBotApi('sendMessage', params));
  assert.equal(server.requests.length, 1);
  assert.deepEqual(redirects, ['error']);
  assert.equal(
    await client.callBotApi('sendMessage', { ...params, text: 'two' }),
    true
  );
  assert.deepEqual(redirects, ['error', 'error']);
  assert.equal(server.requests.length, 2);
  assert.ok(server.requests.every(({ url }) => url.endsWith('/sendMessage')));
  console.log('Telegraf rejected 307, delivered the independent second call');
} finally {
  await server.close();
}
