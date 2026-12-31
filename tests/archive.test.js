import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { telegramExports } from '../examples/telegram-export.mjs';
import { mkdtemp, rm, readFile, mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { decode } from 'lino-objects-codec';
import { WorkerJournal } from '../src/worker-journal.js';
import {
  archive,
  renderArchive,
  previewContacts,
  confirmContacts,
} from '../examples/telegram-archive.mjs';

const id = '9007199254740993';
const peer = '-1001234567890';
const client = {
  iterMessages(chat) {
    assert.equal(chat, peer);
    return [
      {
        id: 4,
        date: 28800,
        from_id: { user_id: BigInt(id) },
        message: '<script>🙂',
        reply_to: { reply_to_msg_id: 2 },
      },
      { id: 3, _: 'messageEmpty' },
      {
        id: 2,
        date: 14401,
        edit_date: 14402,
        entities: [{ user_id: id }],
        action: { _: 'messageActionChatDeleteUser', user_id: id },
      },
      { id: 1, date: 1, fwd_from: {} },
    ];
  },
};
it('stops at the exact four-hour gap and preserves visible evidence', async () => {
  const data = await archive(client, peer);
  assert.equal(data.boundary, 'gap');
  assert.deepEqual(
    data.rows.map((r) => r.id),
    ['2', '4']
  );
  assert.equal(data.rows[1].reply, '2');
  assert.equal(data.users[0].id, id);
  assert.deepEqual(
    data.users[0].evidence.map((e) => e.source),
    ['mention', 'left', 'author']
  );
  assert.equal(data.completeMembership, false);
  assert.equal((await archive(client, peer, { full: true })).rows.length, 3);
  assert.equal((await archive(client, peer, { limit: 1 })).boundary, 'limit');
  assert.deepEqual(
    decode({ notation: renderArchive(data)[0] }),
    JSON.parse(renderArchive(data, 'json')[0])
  );
  assert.match(renderArchive(data, 'md', 1)[0], /part-2.md/);
  assert.match(renderArchive(data, 'html')[0], /&lt;script&gt;🙂/);
  await assert.rejects(
    archive(client, peer, { signal: globalThis.AbortSignal.abort() })
  );
});
it('protects a frozen contact preview through expiry, crash and process replacement', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'anygram-preview-'));
  try {
    const store = new WorkerJournal(directory);
    const data = await archive(client, peer);
    await assert.rejects(previewContacts(store, 1, data, ['5']));
    const { key, ids } = await previewContacts(store, 1, data, [id], 1);
    ids.push('123');
    let calls = 0;
    const options = {
      confirm: true,
      now: 2,
      apply(input) {
        calls++;
        assert.deepEqual(input, [id]);
        throw new Error('Lost response');
      },
    };
    await assert.rejects(
      confirmContacts(store, 1, key, { ...options, confirm: false })
    );
    await assert.rejects(confirmContacts(store, 2, key, options));
    await assert.rejects(
      confirmContacts(store, 1, key, { ...options, now: 300001 })
    );
    await assert.rejects(
      confirmContacts(store, 1, key, options),
      /Lost response/
    );
    assert.equal(
      await confirmContacts(new WorkerJournal(directory), 1, key, options),
      'uncertain'
    );
    assert.equal(calls, 1);
    await assert.rejects(previewContacts(store, 1, data, [id], 4), /Reconcile/);
    const valid = await previewContacts(store, 2, data, [id], 3);
    const confirmed = { confirm: true, now: 4, apply: (input) => [...input] };
    assert.equal(
      await confirmContacts(store, 2, valid.key, confirmed),
      'verified'
    );
    assert.equal(
      await confirmContacts(store, 2, valid.key, options),
      'verified'
    );
    assert.equal(calls, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('exports protected paired parts, media bounds and Lino records for one user', async () => {
  const root = await mkdtemp(join(tmpdir(), 'anygram-export-'));
  try {
    const store = join(root, 'private');
    const folder = join(root, 'export');
    await mkdir(store, { mode: 0o700 });
    let calls = 0;
    const api = telegramExports({
      client: {
        getMe: () => ({ id: 1n }),
        iterMessages(chat) {
          calls++;
          assert.equal(chat, peer);
          return [
            {
              id: 3,
              date: 86401,
              message: '🙂\n'.repeat(60),
              media: { _: 'messageMediaPhoto' },
            },
            {
              id: 2,
              date: 86400,
              message: 'hello',
              media: { _: 'messageMediaPhoto' },
            },
            { id: 1, date: 86399, message: 'yesterday' },
          ];
        },
      },
      store,
      account: '1',
      reveal: (path) => path,
      async *download(message, { maxBytes }) {
        yield Buffer.from([message.id]);
        if (message.id === 3) {
          yield Buffer.alloc(maxBytes);
        }
      },
    });
    assert.equal(api.exportDefaults().scope, 'all');
    assert.equal(api.exportDefaults(true).scope, 'active');
    const input = {
      folder,
      chat: peer,
      formats: ['markdown', 'lino', 'json', 'html'],
      maxLines: 32,
      media: 'all',
      sizeLimitMb: 1,
      from: '1970-01-02',
    };
    for (const patch of [
      { chat: 'Some Group' },
      { chat: 'https://t.me/+invite' },
      { maxLines: 2 },
      { gapHours: 0 },
      { to: '1970-02-30' },
      { scope: 'private' },
    ]) {
      assert.throws(() => api.exportStart({ ...input, ...patch }));
    }
    api.exportStart({ ...input, folder: join(store, 'no') });
    assert.equal((await api.exportWait()).phase, 'failed');
    assert.equal(calls, 0);
    assert.throws(() => api.exportReveal());
    api.exportStart(input);
    assert.throws(() => api.exportStart(input));
    assert.equal((await api.exportWait()).phase, 'complete');
    assert.equal(api.exportStatus().mediaFailures, 1);
    assert.equal(api.exportReveal(), await realpath(folder));
    const read = (name) => readFile(join(folder, name), 'utf8');
    const result = JSON.parse(await read('result.json'));
    assert.deepEqual(decode({ notation: await read('result.lino') }), result);
    assert.deepEqual(
      result.rows.map((m) => m.download),
      ['media-2.bin', 'failed']
    );
    assert.equal(result.rows[0].source_chat, peer);
    await assert.rejects(read('media-3.bin'));
    const rows = [];
    for (const n of [1, 2, 3]) {
      const md = await read(`history-${n}.md`);
      const json = await read(`history-${n}.json`);
      assert.ok(md.split('\n').length <= 32 && json.split('\n').length <= 32);
      rows.push(...JSON.parse(json));
    }
    assert.equal(rows.filter((m) => m.id === '3' && !m.continuation).length, 1);
    assert.equal(rows.at(-1).originalPart, 1);
    api.exportStart(input);
    assert.equal((await api.exportWait()).phase, 'failed');
    assert.equal(calls, 1);
    api.exportStart({ ...input, folder: join(root, 'stop') });
    assert.equal((await api.exportCancel()).phase, 'cancelled');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
