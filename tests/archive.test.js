import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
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
