// Private, credential-free host used only by the migration harness.
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Session, Anygram, createAdapter } from '../src/index.js';
import { isolatedJournal } from '../tests/fixtures/durability.js';
import { call } from './telegram-fixture.mjs';

const account = '55';
const member = '9007199254740993';
const chat = '@fixture';
const document = '9007199254740995';
const start = 'send-start';
function inputFor(command) {
  if (command === 'chat-users') {
    return { chat };
  }
  if (command === 'history-to-markdown') {
    return { chat, folder: resolve('export'), scope: process.env.SCOPE };
  }
  if (command === 'add-chat-users-to-contacts') {
    return { chat, selected: [member] };
  }
  const bot = command === start;
  const recipient = bot ? '42' : member;
  return {
    operation: command,
    account,
    recipient,
    review: 'op1',
    expires: 100,
    user: { id: recipient, accessHash: '13', bot },
    confirm: true,
    ...(bot
      ? {}
      : {
          document,
          sticker: {
            id: document,
            accessHash: '11',
            fileReference: new Uint8Array([1, 2]),
          },
        }),
  };
}
export async function withHost(command, run) {
  const path = resolve('private', '.telegram_session');
  await mkdir('private', { mode: 0o700 });
  const saved = new Session({ authKey: Buffer.alloc(256, 7) }).save('gramjs');
  await writeFile(path, saved, { mode: 0o600, flag: 'wx' });
  const events = [];
  const durability = isolatedJournal();
  const profile = {
    apiId: 7,
    apiHash: 'fixture',
    style: process.env.FIXTURE_STYLE,
    backend: 'native',
    account,
    path,
    create(options) {
      assert.equal(new Session(options.session).save('gramjs'), saved);
      const transport = {
        connect() {
          events.push('connect');
        },
        disconnect() {
          events.push('disconnect');
        },
        call(method, params) {
          events.push(method);
          return call(method, params);
        },
      };
      return new Anygram({
        ...options,
        durability,
        adapters: [createAdapter('native', transport, { kind: 'mtproto' })],
      });
    },
  };
  await run({
    command,
    profile,
    input: inputFor(command),
    privateDirectory: resolve('private'),
    store: durability.store,
    now: durability.now,
    allow(name, id, input) {
      assert.equal(command, name);
      assert.equal(account, id);
      assert.deepEqual(input, inputFor(command));
      return process.env.DENY !== 'yes';
    },
    authorize: () => true,
    readback: () => undefined,
    async report(result) {
      assert.equal(events.at(-1), 'disconnect');
      assert.equal(await readFile(path, 'utf8'), saved);
      await writeFile('result.json', JSON.stringify({ events, result }), {
        flag: 'wx',
      });
    },
  });
}
