import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkerJournal } from '../src/worker-journal.js';
import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { Anygram, createAdapter } from '../src/index.js';
import { greeting } from '../examples/telegram-greetings.mjs';
import { isolatedJournal } from './fixtures/durability.js';

function setup(operation, style = 'gramjs') {
  const start = operation === 'send-start';
  const recipient = '9007199254740993';
  const document = start ? undefined : '9007199254740995';
  const input = {
    account: '55',
    recipient,
    operation,
    review: 'item-5',
    expires: 300000,
    user: { id: recipient, accessHash: '-11', bot: start },
    document,
    sticker: start
      ? undefined
      : {
          id: document,
          accessHash: '12',
          fileReference: new Uint8Array([1, 2]),
        },
  };
  const fixture = { writes: [], input, me: 55n };
  const durability = isolatedJournal();
  const client = new Anygram({
    durability,
    adapters: [
      createAdapter('mtproto', {
        call(name, params) {
          if (name === 'users.getUsers') {
            return [{ _: 'user', id: fixture.me, self: true }];
          }
          fixture.writes.push({ name, params });
          if (fixture.lost) {
            throw new Error('Lost response');
          }
          return { _: 'updatesTooLong' };
        },
      }),
    ],
  });
  fixture.host = {
    client,
    style,
    store: durability.store,
    now: durability.now,
    authorize: () => true,
    readback: (intent, randomId) => ({
      id: 7,
      source: 'server',
      pending: false,
      sender: '55',
      recipient,
      operation,
      randomId,
      text: start ? '/start' : '',
      document,
      ...fixture.override,
    }),
  };
  return fixture;
}
const confirmed = { confirm: true };
for (const style of ['gramjs', 'teleproto']) {
  for (const op of ['message-members', 'send-greeting-sticker', 'send-start']) {
    it(`${style} verifies one scoped ${op} across an uncertain update and restart`, async () => {
      const f = setup(op, style);
      const { host, input, writes } = f;
      for (const override of [
        { source: 'cache' },
        { pending: true },
        { randomId: '0' },
        { sender: '8' },
        { recipient: '9' },
        { id: 0 },
        { document: '10' },
        { text: 'x' },
        { operation: 'other' },
      ]) {
        f.override = override;
        assert.deepEqual(await greeting({ ...host }, input, confirmed), {
          status: 'uncertain',
        });
      }
      f.override = {};
      for (let i = 0; i < 2; i++) {
        assert.deepEqual(await greeting({ ...host }, input, confirmed), {
          status: 'verified',
          id: 7,
        });
      }
      assert.equal(writes.length, 1);
      const [{ name, params }] = writes;
      assert.equal(params.peer.user_id, BigInt(input.recipient));
      if (op === 'send-start') {
        assert.equal(name, 'messages.sendMessage');
        assert.equal(params.message, '/start');
      } else {
        assert.equal(name, 'messages.sendMedia');
        assert.equal(params.media.id.id, BigInt(input.document));
        assert.deepEqual([...params.media.id.file_reference], [1, 2]);
      }
    });
  }
}
it('rejects unreviewed or changed recipients, wrong accounts, expired and revoked permissions', async () => {
  const f = setup('message-members');
  const { host, input } = f;
  await assert.rejects(greeting(host, input));
  for (const patch of [
    { recipient: '8' },
    { expires: 0 },
    { review: ' ' },
    { document: '7' },
    { operation: 'other' },
    { user: { ...input.user, bot: true } },
  ]) {
    await assert.rejects(greeting(host, { ...input, ...patch }, confirmed));
  }
  f.me = 5n;
  await assert.rejects(greeting(host, input, confirmed));
  f.me = 55n;
  let submissions = 0;
  host.authorize = (_, phase) => phase !== 'submit' || ++submissions === 1;
  await assert.rejects(greeting(host, input, confirmed));
  assert.equal(submissions, 2);
  assert.equal(f.writes.length, 0);
});
it('never repeats a lost greeting or lets the same approval target another person', async () => {
  const f = setup('send-start');
  const { host, input } = f;
  f.lost = true;
  await assert.rejects(greeting(host, input, confirmed), /Lost response/);
  const changed = {
    ...input,
    recipient: '9',
    user: { ...input.user, id: '9' },
  };
  await assert.rejects(greeting(host, changed, confirmed));
  f.override = { pending: true };
  assert.deepEqual(await greeting(host, input, confirmed), {
    status: 'uncertain',
  });
  assert.equal(f.writes.length, 1);
});
it('reopens the exact uncertain submission for read-only recovery after expiry', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'anygram-greeting-'));
  try {
    const first = setup('message-members');
    first.host.store = new WorkerJournal(dir);
    first.lost = true;
    await assert.rejects(
      greeting(first.host, first.input, confirmed),
      /Lost response/
    );
    const second = setup('message-members');
    const nonce = String(first.writes[0].params.random_id);
    second.host.store = new WorkerJournal(dir);
    second.host.authorize = (_, phase) => phase !== 'submit';
    second.host.now = () => 300000;
    const observe = second.host.readback;
    second.host.readback = (intent, id) => {
      assert.equal(id, nonce);
      return observe(intent, id);
    };
    const view = { confirm: true, inspectOnly: true };
    await assert.rejects(
      greeting(second.host, { ...second.input, review: 'unseen' }, view)
    );
    assert.deepEqual(await greeting(second.host, second.input, view), {
      status: 'verified',
      id: 7,
    });
    assert.equal(second.writes.length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
