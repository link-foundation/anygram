// Run only synthetic RPCs against the pinned scanner, controller and outbox.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { Anygram, createAdapter } from '../src/index.js';
import { encodeRecord, decodeRecord } from '../src/records.js';
import { isolatedJournal } from '../tests/fixtures/durability.js';
import { metaUsers } from '../examples/meta-users.mjs';
import { scanReply } from './telegram-fixture.mjs';
import { source, select, workspace } from './meta-source.mjs';

async function original(install) {
  for (const name of [
    'chat-users',
    'chat-users-contacts',
    'chat-users-plans',
    'chat-users-runtime',
    'chat-users-scan',
    'chat-users-startup',
    'chat-users-shape',
    'contact-receipt',
    'export-target',
    'group-greeting-shape',
    'greeting-target',
    'greeting-stickers-shape',
  ]) {
    const path = `sources/telegram-${name}.js`;
    await install(path, await source(path));
  }
  for (const path of [
    'automation/outbox.js',
    'automation/safety.js',
    'automation/send-consent.js',
    'automation/vk-sequence-receipt.js',
    'server/redact.js',
    'storage/serialized.js',
  ]) {
    await install(path, await source(path));
  }
  for (const [path, names] of [
    ['sources/telegram-peer-actions.js', ['inputUserOf']],
    ['sources/telegram-stickers.js', ['connect', 'runIn']],
  ]) {
    await install(path, await select(path, names));
  }
  // No unrelated greeting, non-Telegram, browser or settings write access.
  await install(
    'sources/telegram-group-greetings.js',
    'export const createGroupGreetings=()=>({});'
  );
  await install(
    'automation/question-browser-state.js',
    'export const browserAnswerReceipt=(_,draft)=>{if (draft.answer) throw Error(); return null};'
  );
  await install(
    'sources/hh-web-ui.js',
    'export const hhWebChatKey=()=>{throw Error()};'
  );
  await install(
    'storage/acknowledged-record.js',
    'export const saveAcknowledgedRecord=()=>{throw Error()};'
  );
  const path = 'server/routes-telegram-chat-users.js';
  const url = await install(path, await source(path));
  const { CHAT_USERS_POSTS } = await import(url);
  const { createChatUsers } = await import(
    new globalThis.URL('../sources/telegram-chat-users.js', url)
  );
  const { recoverOutbox } = await import(
    new globalThis.URL('../automation/outbox.js', url)
  );
  return { routes: CHAT_USERS_POSTS, createChatUsers, recoverOutbox, url };
}

const person = '9007199254740993';
const chat = '-10073';
function backend(f) {
  return createAdapter('mtproto', {
    async call(method, params) {
      f.calls.push(method);
      assert.ok(f.calls.length < 100);
      if (method === 'channels.getParticipants') {
        f.offsets.push(params.offset);
        if (f.block) {
          await f.block();
        }
      }
      if (method === 'users.getUsers') {
        const [input] = params.id;
        if (input._ === 'inputUserSelf') {
          return [{ _: 'user', self: true, id: f.me, first_name: 'Fixture' }];
        }
        assert.equal(String(input.user_id), person);
        f.rechecked++;
        return [
          {
            _: 'user',
            id: BigInt(person),
            access_hash: 13n,
            first_name: f.rename ? 'Bob' : 'Alice',
            contact: f.saved,
          },
        ];
      }
      if (method === 'contacts.addContact') {
        f.writes.push(params);
        const intent = f.links.get(`telegram-contact-intent:55:${person}`);
        f.reserved = f.links.get(intent?.outbox)?.status;
        f.snapshot = globalThis.structuredClone([...f.links.values()]);
        if (f.drop) {
          throw Error('private transport failure');
        }
        f.saved = !f.noChange;
        return f.missing
          ? { _: 'updatesTooLong' }
          : {
              _: 'updates',
              updates: [],
              users: [],
              chats: [],
              date: 1,
              seq: 1,
            };
      }
      const result = scanReply(method, params);
      if (method === 'contacts.resolveUsername' && f.stale) {
        return { ...result, peer: { _: 'peerChannel', channel_id: 99n } };
      }
      return result;
    },
  });
}
function setup(app, style, rows = []) {
  const f = {
    links: new Map(rows.map((row) => [row.id, row])),
    now: 100000,
    me: 55n,
    calls: [],
    offsets: [],
    writes: [],
    rechecked: 0,
    saved: false,
  };
  const store = {
    get: (id) => Promise.resolve(f.links.get(id)),
    put: (row) => {
      f.links.set(row.id, globalThis.structuredClone(row));
      if (row.finishedAt) {
        f.finish(row);
      }
    },
    delete: (id) => Promise.resolve(f.links.delete(id)),
    query: (match) => Promise.resolve([...f.links.values()].filter(match)),
  };
  const client = new Anygram({
    durability: isolatedJournal(),
    adapters: [backend(f)],
  });
  const account = metaUsers({
    client,
    style,
    userId: '55',
    store,
    createChatUsers: app.createChatUsers,
    now: () => f.now,
    authorize: (scope) =>
      scope.client === client &&
      scope.userId === '55' &&
      scope.action !== f.deny &&
      (!scope.action.startsWith('iter') || scope.id === chat) &&
      (scope.action !== 'add' ||
        (scope.id === person &&
          !scope.sharePhone &&
          scope.firstName === 'Alice')),
  });
  async function post(name, body = {}, expected = 200) {
    const [status, result] = await app.routes[`chat-users-${name}`](
      account,
      body
    );
    assert.equal(status, expected);
    return result;
  }
  async function job(name, body) {
    const end = new Promise((resolve) => {
      f.finish = resolve;
    });
    const result = await post(name, body);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.job.state, 'running');
    return end;
  }
  return { f, store, post, job, account };
}
async function scan({ job, post }) {
  const result = await job('start', {
    chat: '@fixture',
    participantsLimit: 10,
    messagesLimit: 3,
  });
  assert.equal(result.state, 'done', JSON.stringify(result));
  assert.equal(result.chat, chat);
  assert.equal(
    result.coverage.participants.read,
    3,
    JSON.stringify(result.coverage)
  );
  assert.equal(result.coverage.messages.limited, true);
  const first = await post('status', { limit: 1 });
  assert.equal(first.more, true);
  assert.equal(first.users[0].id, person);
  assert.deepEqual(first.users[0].sources, ['participant', 'author']);
  assert.deepEqual(first.users[0].evidence, [5, 4, 3]);
  assert.equal(Object.hasOwn(first.users[0], 'accessHash'), false);
  const rest = await post('status', { offset: 1 });
  assert.equal(rest.users.length, 2);
  assert.equal(rest.more, false);
  const preview = await post('contacts-preview', {
    jobId: result.jobId,
    limit: 1,
  });
  assert.equal(preview.selected, 1, JSON.stringify(preview));
  assert.deepEqual(preview.skipped, { self: 1, bot: 1 });
  return preview;
}
const apply = (plan) => ({ confirm: true, planId: plan.planId });
async function success({ job, post, f }, preview) {
  const body = apply(preview);
  assert.deepEqual(f.offsets, [0, 3]);
  assert.equal(
    (await post('contacts-apply', { planId: body.planId }, 400)).code,
    'bad-request'
  );
  assert.equal(f.writes.length, 0);
  preview.options.sharePhone = true;
  preview.sample[0].id = '99';
  const result = await job('contacts-apply', body);
  assert.equal(result.counts.added, 1, JSON.stringify(result));
  assert.equal(f.rechecked, 2);
  assert.equal(f.reserved, 'sending');
  assert.equal((await post('contacts-apply', body)).code, 'preview-expired');
  assert.equal(f.writes.length, 1);
  assert.equal(String(f.writes[0].id.user_id), person);
  assert.equal(f.writes[0].phone, '');
  assert.ok(!f.writes[0].add_phone_privacy_exception);
  const { results } = await post('status');
  assert.equal(results[0].status, 'added');
  assert.equal(results[0].user, person);
}
async function refusal({ f, post, job }, preview, mode) {
  const body = apply(preview);
  if (mode === 'expired') {
    f.now += 300000;
    assert.equal((await post('contacts-apply', body)).code, 'preview-expired');
  } else if (mode === 'account') {
    f.me = 66n;
    assert.equal((await post('contacts-apply', body)).ok, false);
  } else if (mode === 'rename' || mode === 'revoked') {
    f.rename = mode === 'rename';
    if (mode === 'revoked') {
      f.deny = 'add';
    }
    const result = await job('contacts-apply', body);
    assert.equal(f.rechecked, 1);
    assert.equal(result.counts.failed, 1);
  } else if (mode === 'changed') {
    f.saved = true;
    const result = await job('contacts-apply', body);
    assert.equal(result.counts.skipped, 1);
  } else {
    f.links.set('automation-settings:global', {
      optOut: [{ source: 'telegram', chat: person }],
    });
    const result = await job('contacts-apply', body);
    assert.equal(result.counts.failed, 1);
    assert.equal((await post('status')).results[0].code, 'opted-out');
  }
  assert.equal(f.writes.length, 0);
}
async function restart(app, style, rows, mode) {
  const reopened = setup(app, style, rows);
  try {
    const recovered = await app.recoverOutbox(reopened.store);
    assert.equal(recovered, mode === 'interrupted' ? 1 : 0);
    const fresh = await scan(reopened);
    const result = await reopened.job('contacts-apply', apply(fresh));
    assert.equal(result.counts.unknown, 1);
    assert.equal(reopened.f.writes.length, 0);
    assert.equal(
      (await reopened.post('status')).results[0].code,
      'previous-outcome-unknown'
    );
  } finally {
    await reopened.account.close();
  }
}
async function unknown(test, preview, app, style, mode) {
  const { f, job, account } = test;
  f.drop = mode === 'drop';
  f.missing = mode === 'missing';
  f.noChange = mode === 'noChange';
  const result = await job('contacts-apply', apply(preview));
  assert.equal(f.writes.length, 1);
  assert.equal(f.reserved, 'sending');
  if (mode !== 'interrupted') {
    assert.equal(result.state, 'partial');
    assert.equal(result.stopped, 'unknown-send');
    assert.equal(result.counts.unknown, 1);
  }
  await account.close();
  const rows = mode === 'interrupted' ? f.snapshot : [...f.links.values()];
  assert.ok(!JSON.stringify(rows).includes('private transport failure'));
  assert.ok(!JSON.stringify(rows).includes('accessHash'));
  for (const format of ['lino', 'json']) {
    const path = new globalThis.URL(`../${style}-${mode}.${format}`, app.url);
    await writeFile(path, encodeRecord(rows, format), {
      mode: 0o600,
      flag: 'wx',
    });
    const read = decodeRecord(await readFile(path, 'utf8'), format);
    assert.deepEqual(read, rows);
    await restart(app, style, read, mode);
  }
}
async function cancel({ f, post, job }) {
  const { promise, resolve } = Promise.withResolvers();
  const wait = Promise.withResolvers();
  f.block = () => {
    resolve();
    return wait.promise;
  };
  const end = job('start', {
    chat: '@fixture',
    participantsLimit: 10,
    messagesLimit: 3,
  });
  await Promise.race([
    promise,
    end.then(() => assert.fail('scan ended before cancellation')),
  ]);
  try {
    assert.equal((await post('cancel')).job.state, 'cancelling');
  } finally {
    wait.resolve();
  }
  assert.equal((await end).state, 'cancelled');
  assert.equal(f.calls.includes('messages.getHistory'), false);
  assert.equal(f.writes.length, 0);
}
await workspace(async (install) => {
  const app = await original(install);
  for (const style of ['gramjs', 'teleproto']) {
    for (const mode of [
      'success',
      'expired',
      'account',
      'changed',
      'rename',
      'revoked',
      'stale',
      'consent',
      'cancel',
      'drop',
      'missing',
      'noChange',
      'interrupted',
    ]) {
      const test = setup(app, style);
      try {
        if (mode === 'stale') {
          await scan(test);
          test.f.stale = true;
          assert.equal(
            (await test.post('start', { chat: '@fixture' })).ok,
            false
          );
          assert.equal(
            test.f.calls.filter(
              (method) => method === 'contacts.resolveUsername'
            ).length,
            2
          );
          assert.equal(test.f.writes.length, 0);
          continue;
        }
        if (mode === 'cancel') {
          await cancel(test);
          continue;
        }
        const preview = await scan(test);
        if (mode === 'success') {
          await success(test, preview);
        } else if (
          ['drop', 'missing', 'noChange', 'interrupted'].includes(mode)
        ) {
          await unknown(test, preview, app, style, mode);
        } else {
          await refusal(test, preview, mode);
        }
      } finally {
        await test.account.close();
      }
    }
    console.log(
      style,
      'Meta Sovereign chat users, contact plans and outbox restart checks passed'
    );
  }
});
