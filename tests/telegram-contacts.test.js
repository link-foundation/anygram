import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { Anygram, Api, createAdapter } from '../src/index.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkerJournal } from '../src/worker-journal.js';
import { isolatedJournal } from './fixtures/durability.js';
import { chatUsers, contacts } from '../examples/telegram-contacts.mjs';

const id = '9007199254740993';
const selection = { chat: '@fixture', selected: [id, id] };
const peer = { _: 'peerChannel', channel_id: 73n };
const chat = { _: 'channel', id: 73n, access_hash: 11n, username: 'fixture' };
const member = { _: 'user', id: BigInt(id), access_hash: 12n };
const message = {
  _: 'messageService',
  id: 3,
  date: 5,
  from_id: { _: 'peerUser', user_id: member.id },
  peer_id: peer,
  action: { _: 'messageActionChatCreate', users: [member.id, 88n] },
};
function setup(style = 'gramjs') {
  const state = { writes: [], read: [], now: 5, member };
  const methods = {
    'contacts.resolveUsername': () => ({ peer, chats: [chat], users: [] }),
    'messages.getHistory': ({ offset_id }) => ({
      _: 'messages.messages',
      messages: offset_id ? [] : [message],
      users: [state.member],
      chats: [chat],
    }),
    'channels.getParticipants': ({ offset }) => {
      if (state.hidden) {
        throw new Error(state.hidden);
      }
      const users = offset
        ? []
        : [state.member, { _: 'user', id: 42n, bot: true, access_hash: 18n }];
      return {
        _: 'channels.channelParticipants',
        count: 33,
        users,
        participants: users.map((user) => ({
          _: 'channelParticipant',
          user_id: user.id,
        })),
      };
    },
    'contacts.addContact': (params) => {
      state.writes.push(params);
      if (state.lost) {
        throw new Error('TIMEOUT');
      }
      return { _: 'updatesTooLong' };
    },
    'contacts.getContacts': () => ({
      _: 'contacts.contacts',
      contacts: state.read.map((user_id) => ({ _: 'contact', user_id })),
      users: [],
    }),
  };
  const durability = isolatedJournal();
  const scoped = new Anygram({
    durability,
    adapters: [
      createAdapter('mtproto', {
        call(method, params) {
          assert.ok(Object.hasOwn(methods, method), method);
          return methods[method](params);
        },
      }),
    ],
  });
  const ctx = { client: scoped[style], Api, account: '55', scoped };
  const host = {
    store: durability.store,
    now: () => state.now,
    authorize: (intent) => {
      assert.equal(intent.source, '-10073');
      assert.deepEqual(intent.ids, [id]);
      assert.ok(Object.isFrozen(intent) && Object.isFrozen(intent.ids));
      return true;
    },
  };
  return { ctx, state, host, run: (input) => contacts(ctx, host, input) };
}
it('merges visible history and participants and distinguishes hidden lists from timeouts', async () => {
  const { ctx, state } = setup();
  const data = await chatUsers(ctx, selection.chat);
  assert.equal(data.visibility, 'partial');
  assert.equal(data.completeMembership, false);
  assert.deepEqual(
    data.users.map((user) => user.id),
    [id, '88', '42']
  );
  assert.deepEqual(
    data.users[0].evidence.map((e) => e.source),
    ['author', 'joined', 'participant']
  );
  state.hidden = 'CHAT_ADMIN_REQUIRED';
  assert.equal((await chatUsers(ctx, selection.chat)).visibility, 'hidden');
  state.hidden = 'TIMEOUT';
  await assert.rejects(chatUsers(ctx, selection.chat), /TIMEOUT/);
});
for (const style of ['gramjs', 'teleproto']) {
  it(`${style} writes only the reviewed ID and verifies the contact via a server read`, async () => {
    const { state, run } = setup(style);
    const preview = await run(selection);
    const confirm = { key: preview.key, confirm: true };
    assert.deepEqual(preview.ids, [id]);
    assert.equal(preview.source, '-10073');
    preview.ids.push('42');
    await assert.rejects(run({ key: preview.key }));
    await assert.rejects(run({ ...confirm, chat: '@other' }));
    await assert.rejects(run({ ...confirm, selected: ['42'] }));
    assert.equal(state.writes.length, 0);
    state.read = [42n];
    assert.equal(await run(confirm), 'uncertain');
    const [sent] = state.writes;
    assert.equal(sent.id.user_id, BigInt(id));
    assert.equal(sent.id.access_hash, 12n);
    assert.equal(sent.phone, '');
    assert.equal(sent.first_name, `User ${id}`);
    assert.equal(sent.add_phone_privacy_exception, false);
    state.read = [member.id, 42n];
    assert.equal(await run(confirm), 'uncertain');
    assert.equal(await run({ ...confirm, inspectOnly: true }), 'verified');
    assert.equal(await run(confirm), 'verified');
    assert.equal(state.writes.length, 1);
  });
}
it('reconciles after a crash without another submission or a fresh preview', async () => {
  const root = await mkdtemp(join(tmpdir(), 'anygram-contacts-'));
  try {
    const { state, host, run } = setup();
    host.store = new WorkerJournal(root);
    const { key } = await run(selection);
    state.lost = true;
    await assert.rejects(run({ key, confirm: true }), /TIMEOUT/);
    host.store = new WorkerJournal(root);
    state.now = 600000;
    state.read = [member.id];
    assert.equal(
      await run({ key, confirm: true, inspectOnly: true }),
      'verified'
    );
    assert.equal(state.writes.length, 1);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
it('blocks unknown, bot, self and ineligible users and checks approval again after pacing', async () => {
  const { state, host, run } = setup();
  for (const user of ['42', '55', '123']) {
    await assert.rejects(run({ ...selection, selected: [user] }));
  }
  for (const flag of ['fake', 'scam', 'deleted', 'contact', 'support']) {
    state.member = { ...member, [flag]: true };
    await assert.rejects(run(selection));
  }
  state.member = member;
  const { key } = await run(selection);
  let checks = 0;
  host.authorize = () => ++checks === 1;
  await assert.rejects(run({ key, confirm: true }), /scope/);
  assert.equal(checks, 2);
  assert.equal(state.writes.length, 0);
});
