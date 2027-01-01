import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { Anygram, Api, createAdapter } from '../src/index.js';
import { mkdtemp, mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { telegramExports } from '../examples/telegram-export.mjs';
import { archive } from '../examples/telegram-archive.mjs';
import { isolatedJournal } from './fixtures/durability.js';

const peer = { _: 'peerChannel', channel_id: 73n };
const chat = { _: 'channel', id: 73n, username: 'fixture', access_hash: 12n };
const member = 9007199254740993n;
const row = (id, date) => ({
  _: 'message',
  id,
  date,
  peer_id: peer,
  from_id: { _: 'peerUser', user_id: member },
  message: `row ${id}`,
});
function setup(page) {
  const offsets = [];
  const client = new Anygram({
    durability: isolatedJournal(),
    adapters: [
      createAdapter('mtproto', {
        call(method, params) {
          switch (method) {
            case 'users.getUsers':
              return [{ _: 'user', id: 55n, self: true }];
            case 'contacts.resolveUsername':
              assert.equal(params.username, 'fixture');
              return { peer, chats: [chat], users: [] };
            case 'messages.getDialogs':
              return {
                _: 'messages.dialogs',
                dialogs: [{ _: 'dialog', peer, top_message: 5 }],
                chats: [chat],
                users: [],
                messages: [row(5, 30000)],
              };
            default:
              assert.equal(method, 'messages.getHistory');
              assert.equal(params.peer.channel_id, 73n);
              assert.ok(offsets.length < 5);
              offsets.push(params.offset_id);
              return {
                _: 'messages.messagesSlice',
                messages: page(params.offset_id),
                users: [],
                chats: [],
              };
          }
        },
      }),
    ],
  });
  return { client, offsets };
}
const pages = {
  0: [row(5, 30000), { _: 'messageEmpty', id: 4 }],
  4: [
    {
      ...row(3, 29999),
      action: { _: 'messageActionChatAddUser', users: [member, 7n] },
      edit_date: 30001,
    },
  ],
  3: [row(2, 15599)],
  2: [row(1, 15598)],
  1: [],
};
for (const style of ['canonical', 'gramjs', 'teleproto']) {
  it(`${style} resolves signed channel IDs on a fresh account and exhausts short history pages`, async () => {
    const { client, offsets } = setup((offset) => pages[offset]);
    const data = await archive(
      style === 'canonical' ? client : client[style],
      '-10073',
      { full: true }
    );
    assert.deepEqual(offsets, [0, 4, 3, 2, 1]);
    assert.deepEqual(
      data.rows.map((m) => m.id),
      ['1', '2', '3', '5']
    );
    assert.equal(data.rows[2].edited, new Date(30001000).toISOString());
    assert.deepEqual(
      data.users.map((user) => user.id),
      [String(member), '7']
    );
    assert.equal(data.completeMembership, false);
  });
}
it('stops at the four-hour gap on a later page and retains the numeric source of a username', async () => {
  const { client, offsets } = setup((offset) => pages[offset]);
  const data = await archive(client, '@fixture');
  assert.deepEqual(offsets, [0, 4, 3]);
  assert.equal(data.boundary, 'gap');
  assert.deepEqual(
    data.rows.map((m) => m.source_chat),
    ['-10073', '-10073']
  );
});
it('fails closed on a timeout, stalled cursor, missing history or foreign peer before exporting media', async () => {
  for (const fail of [
    () => {
      throw new Error('TIMEOUT');
    },
    () => pages[0],
    () => undefined,
    () => [
      {
        ...row(3, 29999),
        peer_id: { _: 'peerUser', user_id: 73n },
        media: { _: 'messageMediaPhoto' },
      },
    ],
  ]) {
    let downloaded = 0;
    const { client, offsets } = setup((offset) => (offset ? fail() : pages[0]));
    await assert.rejects(
      archive(client, '@fixture', {
        full: true,
        media: () => {
          downloaded++;
        },
      }),
      /TIMEOUT|history|peer/i
    );
    assert.deepEqual(offsets, [0, 4]);
    assert.equal(downloaded, 0);
  }
});
it('keeps the basic chat -100 distinct from a marked channel and rejects imprecise IDs', async () => {
  const { client, offsets } = setup(() => []);
  assert.deepEqual(await client.getInputEntity('-100'), {
    _: 'inputPeerChat',
    chat_id: 100n,
  });
  await assert.rejects(archive(client, Number(member)), /peer/);
  assert.deepEqual(offsets, []);
});
it('refuses an unmodified response for a history walk without a cache', async () => {
  const client = new Anygram({
    durability: isolatedJournal(),
    adapters: [
      createAdapter('mtproto', {
        call() {
          return { _: 'messages.messagesNotModified', count: 77 };
        },
      }),
    ],
  });
  await assert.rejects(archive(client, '-7'), /history/);
});
it('does not publish or reveal an incomplete export when a later page times out', async () => {
  const root = await mkdtemp(join(tmpdir(), 'anygram-history-'));
  try {
    const store = join(root, 'private');
    const folder = join(root, 'archive');
    await mkdir(store, { mode: 0o700 });
    const { client, offsets } = setup((offset) => {
      if (offset) {
        throw new Error('TIMEOUT private');
      }
      return pages[0];
    });
    const events = [];
    const api = telegramExports({
      client,
      account: '55',
      store,
      debug: (event) => events.push(event),
      reveal: assert.fail,
    });
    api.exportStart({
      chat: '@fixture',
      folder,
      formats: ['markdown', 'lino', 'json'],
    });
    const status = await api.exportWait();
    assert.equal(status.phase, 'failed');
    assert.equal(status.count, 1);
    assert.deepEqual(offsets, [0, 4]);
    assert.deepEqual(events, [
      { event: 'export.stopped', stage: 'reading', phase: 'failed' },
    ]);
    assert.throws(() => api.exportReveal(), /Invalid/);
    assert.deepEqual(await readdir(folder), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it('counts deleted rows toward the scan bound in every style', async () => {
  for (const style of ['canonical', 'gramjs', 'teleproto']) {
    const { client, offsets } = setup((offset) => pages[offset]);
    const data = await archive(
      style === 'canonical' ? client : client[style],
      '@fixture',
      { limit: 1 }
    );
    assert.equal(data.boundary, 'limit');
    assert.deepEqual(offsets, [0]);
  }
});
it('counts a repeated mention once and distinguishes self-joins from authorship', async () => {
  for (const action of [
    'messageActionChatJoinedByLink',
    'messageActionChatJoinedByRequest',
  ]) {
    const { client } = setup((offset) =>
      offset
        ? []
        : [
            {
              ...row(2, 55),
              action: { _: action },
              entities: [{ user_id: member }, { user_id: member }],
            },
          ]
    );
    const data = await archive(client, '@fixture');
    assert.deepEqual(data.users, [
      {
        id: String(member),
        evidence: ['author', 'mention', 'joined'].map((source) => ({
          message: '2',
          source,
        })),
      },
    ]);
  }
});
it('uses individual RPC pages for strict exports even with a high-level SDK collection', async () => {
  const offsets = [];
  const client = new Anygram({
    durability: isolatedJournal(),
    adapters: [
      createAdapter(
        'gramjs',
        {
          getMessages: () => [],
          getInputEntity: () => {
            throw new Error('cold vendor cache');
          },
          invoke(request) {
            if (request.className === 'contacts.ResolveUsername') {
              return { peer, chats: [chat], users: [] };
            }
            assert.equal(request.className, 'messages.GetHistory');
            offsets.push(request.offsetId);
            return {
              _: 'messages.messagesSlice',
              messages: pages[request.offsetId],
              chats: [],
              users: [],
            };
          },
        },
        { Api }
      ),
    ],
  });
  const data = await archive(client, '@fixture', { full: true });
  assert.deepEqual(offsets, [0, 4, 3, 2, 1]);
  assert.equal(data.rows.length, 4);
});
