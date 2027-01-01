// The actual chat draft writer, controllers and update mapper from the pin.
// All connections, authorization, time and credentials stay inside this fixture.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { Api, Anygram, createAdapter } from '../src/index.js';
import { encodeRecord, decodeRecord } from '../src/records.js';
import { metaDrafts } from '../examples/meta-drafts.mjs';
import { isolatedJournal } from '../tests/fixtures/durability.js';
import { source, select, workspace } from './meta-source.mjs';

async function app(install) {
  async function subset(name, parts, extra = '') {
    const path = `sources/telegram-${name}.js`;
    return install(path, `${await select(path, parts)}\n${extra}`);
  }
  await subset('stickers', ['runIn', 'connect', 'connected', 'failureOf']);
  await subset('catchup', ['RESULT_UPDATES', 'updatesOfResult']);
  await install(
    'sources/telegram-history.js',
    'export const rawMessage=undefined;'
  );
  await install(
    'sources/telegram-voice-chat.js',
    'export const shapeCall=undefined;'
  );
  const updates = 'sources/telegram-updates.js';
  await install(updates, await source(updates));
  const live = await subset(
    'account-live',
    [
      'SOURCE',
      'isoOf',
      'READ_FIELDS',
      'readLinkId',
      'readLink',
      'chatStateWriters',
    ],
    'export {chatStateWriters};'
  );
  const messaging = await subset(
    'account',
    ['SOURCE', 'createMessaging'],
    `
    import {readLink} from './telegram-account-live.js';
    const readTelegramCredentials=store=>({kind:store.kind});
    const createDialogState=()=>undefined;
    export {createMessaging};`
  );
  const drafts = 'sources/telegram-drafts.js';
  return {
    ...(await import(live)),
    ...(await import(messaging)),
    ...(await import(await install(drafts, await source(drafts)))),
  };
}

const chat = '9007199254740993';
const input = new Api.InputPeerUser({ userId: BigInt(chat), accessHash: 5n });
const user = { _: 'peerUser', user_id: BigInt(chat) };
const channel = { _: 'peerChannel', channel_id: 42n };
const text = '**literal** 🙂';
const now = () => 1234567000;
const draft = (message = text, peer = user) => ({
  _: 'updateDraftMessage',
  peer,
  draft: { _: 'draftMessage', message, date: 1234567 },
});
const list = (...updates) => ({
  _: 'updates',
  users: [],
  chats: [],
  seq: 1,
  date: 1234567,
  updates,
});
const partial = { _: 'updatesTooLong' };
const state = (rows, mode = 'user') => ({
  kind: mode,
  get: (key) => rows.find((row) => row.id === key),
  query: (test) => rows.filter(test),
  put(record) {
    const index = rows.findIndex((row) => row.id === record.id);
    if (index < 0) {
      rows.push(record);
    } else {
      rows[index] = record;
    }
  },
});

async function post(api, account, name, body = {}) {
  const url = `/api/telegram/${name}`;
  const req = { url, method: 'POST', trusted: true, headers: {}, body };
  const res = {};
  await api.handleTelegramRoutes(req, res, url, {
    telegramAccount: account,
    authorizeTelegram: () => true,
  });
  return res.answer;
}

async function baseline(api, modules, seed) {
  for (const [name, result] of [
    ['draft', false],
    ['drafts-clear', false],
    ['drafts-sync', partial],
  ]) {
    const rows = globalThis.structuredClone(seed);
    const store = state(rows);
    const calls = [];
    const client = {
      invoke(request) {
        calls.push(request);
        return result;
      },
    };
    const env = {
      now,
      store,
      importer: () => ({ Api, helpers: { returnBigInt: BigInt } }),
      live: { draft: modules.chatStateWriters({ store, now }).onDraft },
      connection: {
        open: () => ({ client }),
        withPeer: (_client, _chat, use) => use(input),
      },
    };
    const account = {
      ...modules.createMessaging(env),
      ...modules.createDrafts(env, { userClient: () => client }),
    };
    const [status, answer] = await post(api, account, name, {
      chat,
      text: null,
    });
    assert.equal(status, 200);
    assert.equal(answer.ok, true);
    assert.equal(calls.length, 1);
    if (name === 'draft') {
      assert.equal(calls[0].message, '');
    }
    assert.equal(rows[0].draft, '');
  }
}

function setup(modules, style, file) {
  const calls = [];
  const fixture = {
    calls,
    allowed: true,
    peer: input,
    ack: true,
    answer: list(draft()),
    kind: 'user',
  };
  const client = new Anygram({
    durability: isolatedJournal(),
    adapters: [
      createAdapter('mtproto', {
        call(method, params) {
          calls.push({ method, params });
          if (method === 'messages.getAllDrafts') {
            return fixture.answer;
          }
          if (fixture.ack instanceof Error) {
            throw fixture.ack;
          }
          return fixture.ack;
        },
      }),
    ],
  });
  async function read() {
    const data = decodeRecord(await readFile(file, 'utf8'));
    assert.deepEqual(decodeRecord(encodeRecord(data, 'json'), 'json'), data);
    return data;
  }
  const options = {
    ...modules,
    userId: '55',
    client,
    style,
    now,
    authorize: ({ userId, client: selected }) =>
      userId === '55' && selected === client && fixture.allowed,
    resolvePeer: () => fixture.peer,
    queue: {
      run(key, priority, use) {
        assert.equal(priority, 'view');
        if (fixture.revoke) {
          fixture.allowed = false;
        }
        return use();
      },
    },
    claim() {
      if (fixture.claimed) {
        return false;
      }
      fixture.claimed = true;
      return true;
    },
    async transaction(use) {
      const rows = await read();
      const answer = await use(state(rows, fixture.kind));
      if (fixture.failCommit) {
        throw new Error('commit failed');
      }
      await writeFile(file, encodeRecord(rows));
      return answer;
    },
  };
  return { read, fixture, open: () => metaDrafts(options) };
}

async function positiveCases(api, modules, style, install, seed) {
  const file = new globalThis.URL(
    await install(`${style}/links.lino`, encodeRecord(seed))
  );
  const { open, read, fixture: f } = setup(modules, style, file);
  const save = await post(api, open(), 'draft', { chat, text });
  assert.deepEqual(save, [200, { ok: true }]);
  assert.deepEqual(
    f.calls.map((item) => item.method),
    ['messages.saveDraft', 'messages.getAllDrafts']
  );
  assert.equal(f.calls[0].params.message, text);
  assert.equal(f.calls[0].params.peer.user_id, BigInt(chat));
  assert.deepEqual((await read())[0], {
    ...seed[0],
    draft: text,
    draftAt: new Date(now()).toISOString(),
  });
  f.answer = {
    ...list(draft('other', channel)),
    _: 'updatesCombined',
    seq_start: 1,
  };
  assert.deepEqual(await post(api, open(), 'drafts-sync'), [
    200,
    { ok: true, drafts: 1, cleared: 1 },
  ]);
  const [stale, current] = await read();
  assert.equal(stale.draft, '');
  assert.equal(stale.inboxMaxId, 7);
  assert.equal(current.chat, '-10042');
  assert.equal(current.draft, 'other');
  assert.equal(current.draftAt, new Date(now()).toISOString());
  f.claimed = false;
  f.answer = list();
  assert.deepEqual(await post(api, open(), 'drafts-clear'), [
    200,
    { ok: true, cleared: 1 },
  ]);
  assert.equal((await read())[1].draft, '');
  f.claimed = false;
  assert.deepEqual(await post(api, open(), 'draft', { chat, text: '' }), [
    200,
    { ok: true },
  ]);
  assert.equal(f.calls.at(-2).params.message, '');
}

async function failures(api, modules, style, install, seed) {
  const file = new globalThis.URL(
    await install(`${style}/negative.lino`, encodeRecord(seed))
  );
  const badSnapshots = [
    partial,
    {},
    list(draft(), draft()),
    list({ ...draft(), top_msg_id: 1 }),
    list({ ...draft(), saved_peer_id: user }),
    list(draft('', user)),
    list(draft(text, { _: 'peerUser', user_id: 2 ** 53 })),
    list({ ...draft(), draft: { _: 'unsupported' } }),
    list({ ...draft(), draft: { _: 'draftMessageEmpty', message: 'hidden' } }),
    list(draft('x', { _: 'peerChat', chat_id: 10042n })),
    list(draft('x', { _: 'peerChat', chat_id: 42n, user_id: 5n })),
    list({ ...draft(), draft: { ...draft().draft, no_webpage: true } }),
    { ...list(), chats: undefined },
    list({ _: 'updateConfig' }),
  ];
  for (const [name, settings, expected] of [
    ...badSnapshots.map((answer) => ['drafts-sync', { answer }, 1]),
    ['draft', { kind: 'bot' }, 0],
    ['draft', { peer: new Api.InputPeerChat({ chatId: BigInt(chat) }) }, 0],
    ['draft', { peer: new Api.InputPeerUser({ userId: BigInt(chat) }) }, 0],
    ['draft', { allowed: false }, 0],
    ['draft', { ack: false }, 1],
    ['draft', { ack: new Error('response lost') }, 1],
    ['draft', { answer: list(draft('old')) }, 2],
    ['draft', { failCommit: true }, 2],
    ['drafts-clear', { ack: false }, 1],
    ['drafts-clear', { revoke: true }, 0],
    ['drafts-clear', { answer: list(draft()) }, 2],
  ]) {
    const { open, read, fixture: f } = setup(modules, style, file);
    Object.assign(f, settings);
    const send = () => post(api, open(), name, { chat, text });
    const failed = [200, { ok: false, code: 'draft-unverified' }];
    assert.deepEqual(await send(), failed, name);
    if (f.claimed) {
      assert.deepEqual(await send(), failed);
    }
    assert.equal(f.calls.length, expected, name);
    assert.deepEqual(await read(), seed);
  }
  const { open, fixture } = setup(modules, style, file);
  for (const body of [
    { chat },
    { chat, text: null },
    { chat, text: 42 },
    { chat, text: 'x'.repeat(20001) },
  ]) {
    assert.equal((await post(api, open(), 'draft', body))[0], 400);
  }
  assert.equal(fixture.calls.length, 0);
}

export async function verifyDrafts(original, migrated) {
  await workspace(async (install) => {
    const modules = await app(install);
    const seed = [modules.readLink(chat, { draft: 'old', inboxMaxId: 7 })];
    await baseline(original, modules, seed);
    for (const style of ['gramjs', 'teleproto']) {
      await positiveCases(migrated, modules, style, install, seed);
      await failures(migrated, modules, style, install, seed);
    }
  });
  console.log(
    'Original Meta draft actions, guarded reads, writes and rollback passed on both SDK styles'
  );
}
