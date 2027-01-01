// Execute the four original handlers, their action implementations and their
// error paths with inert transports. Compare both pinned SDK wire encodings.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Api as GramApi } from 'telegram/tl/index.js';
import { Api as TeleApi } from 'teleproto/tl/index.js';
import { Api, Anygram, createAdapter } from '../src/index.js';
import { encodeRecord, decodeRecord } from '../src/records.js';
import { gramRequest } from '../src/requests.js';
import { isolatedJournal } from '../tests/fixtures/durability.js';
import { metaAccount } from '../examples/meta-account.mjs';
import { select, source, workspace } from './meta-source.mjs';

async function modules(install) {
  const installOriginal = async (path) =>
    import(await install(path, await source(path)));
  const utilities = 'sources/telegram-stickers.js';
  const info = 'sources/telegram-chat-info.js';
  await install(
    utilities,
    await select(utilities, ['runIn', 'connect', 'connected', 'failureOf'])
  );
  await install(info, await select(info, ['statusOf']));
  const { CONTACTS_POSTS } = await installOriginal(
    'server/routes-telegram-contacts.js'
  );
  const { TRANSCRIBE_POSTS } = await installOriginal(
    'server/routes-telegram-transcribe.js'
  );
  return {
    posts: { ...CONTACTS_POSTS, ...TRANSCRIBE_POSTS },
    ...(await installOriginal('sources/telegram-contacts.js')),
    ...(await installOriginal('sources/telegram-transcribe.js')),
  };
}

const now = () => 1234567890000;
const chat = '9007199254740993';
const peer = new Api.InputPeerUser({ userId: BigInt(chat), accessHash: 77n });
const message = { chat, id: 42 };
const transcriptionId = '9007199254740995';
const rating = { ...message, good: false, transcriptionId };
const pending = {
  _: 'messages.transcribedAudio',
  transcription_id: BigInt(transcriptionId),
  pending: true,
  text: 'a',
  trial_remains_num: 0,
  trial_remains_until_date: 500,
};
const final = { ...pending, pending: false, text: 'a 🙂' };
const statuses = [
  {
    _: 'contactStatus',
    user_id: BigInt(chat),
    status: { _: 'userStatusOnline', expires: 999 },
  },
  {
    _: 'contactStatus',
    user_id: 2n,
    status: { _: 'userStatusOffline', was_online: 101 },
  },
  { _: 'contactStatus', user_id: 3n, status: { _: 'userStatusRecently' } },
];
const expected = {
  'contact-statuses': new Api.contacts.GetStatuses(),
  'message-read-time': new Api.messages.GetOutboxReadDate({ peer, msgId: 42 }),
  transcribe: new Api.messages.TranscribeAudio({ peer, msgId: 42 }),
  'transcribe-rate': new Api.messages.RateTranscribedAudio({
    peer,
    msgId: 42,
    transcriptionId: BigInt(transcriptionId),
    good: false,
  }),
};

function storage(install, style) {
  const files = new Map();
  return {
    async get(key) {
      if (!files.has(key)) {
        return;
      }
      const record = decodeRecord(await readFile(files.get(key), 'utf8'));
      assert.equal(record.id, key);
      assert.deepEqual(
        decodeRecord(encodeRecord(record, 'json'), 'json'),
        record
      );
      return record;
    },
    async put(record) {
      const content = encodeRecord(record);
      if (files.has(record.id)) {
        await writeFile(files.get(record.id), content);
      } else {
        files.set(
          record.id,
          fileURLToPath(await install(`${style}/${files.size}.lino`, content))
        );
      }
    },
  };
}

function setup(app, style, store) {
  const calls = [];
  const state = { allowed: true, peer, calls };
  const client = new Anygram({
    durability: isolatedJournal(),
    adapters: [
      createAdapter(
        'native',
        {
          call(method, params) {
            calls.push({ method, params });
            if (state.reply instanceof Error) {
              throw state.reply;
            }
            return state.reply;
          },
        },
        { kind: 'mtproto' }
      ),
    ],
  });
  const account = metaAccount({
    ...app,
    client,
    style,
    userId: '55',
    store,
    now,
    queue: {
      run(key, priority, task) {
        assert.equal(priority, 'view');
        if (state.revoke) {
          state.allowed = false;
        }
        return task();
      },
    },
    resolvePeer: () => state.peer,
    authorize: (input) =>
      input.userId === '55' && input.client === client && state.allowed,
  });
  async function check(name, body, reply, result) {
    calls.length = 0;
    state.reply = reply;
    const actual = await app.posts[name](account, body);
    assert.deepEqual(actual, [200, result], name);
    assert.equal(calls.length, 1, name);
    const call = calls[0];
    for (const vendor of [GramApi, TeleApi]) {
      const encoded = gramRequest(vendor, call).getBytes();
      assert.deepEqual(
        new Uint8Array(encoded),
        new Uint8Array(expected[name].getBytes()),
        name
      );
    }
  }
  return { state, account, check };
}

async function permissions({ posts }, { account, state }) {
  for (const [name, handler] of Object.entries(posts)) {
    state.allowed = false;
    assert.deepEqual(
      await handler(account, rating),
      [200, { ok: false, supported: false }],
      name
    );
    assert.equal((await handler({}, rating))[0], 400);
    state.allowed = true;
    if (name !== 'contact-statuses') {
      assert.equal((await handler(account, { ...rating, id: 0 }))[0], 400);
    }
  }
  assert.equal(
    (await posts['message-read-time'](account, { ...message, chat: '-1' }))[0],
    400
  );
  assert.equal(
    (await posts['transcribe-rate'](account, { ...rating, good: 0 }))[0],
    400
  );
  state.peer = new Api.InputPeerChat({ chatId: BigInt(chat) });
  assert.equal((await posts.transcribe(account, message))[1].ok, false);
  state.peer = peer;
  state.revoke = true;
  assert.equal((await posts.transcribe(account, message))[1].supported, false);
  state.revoke = false;
  state.allowed = true;
  await assert.rejects(posts.transcribe(account, { ...message, id: 2 ** 31 }));
  assert.equal(state.calls.length, 0);
}

async function contacts(app, { check }) {
  await check('contact-statuses', {}, statuses, {
    ok: true,
    statuses: [
      { id: chat, online: true },
      { id: '2', online: false, lastSeen: '1970-01-01T00:01:41.000Z' },
      { id: '3', online: false, lastSeen: 'recently' },
    ],
  });
  await check(
    'message-read-time',
    message,
    { _: 'outboxReadDate', date: 102 },
    { ok: true, read: true, date: 102000 }
  );
  await check('message-read-time', message, new Error('MESSAGE_NOT_READ_YET'), {
    ok: true,
    read: false,
  });
  for (const [name, code] of [
    ['USER_PRIVACY_RESTRICTED', 'peer-privacy'],
    ['YOUR_PRIVACY_RESTRICTED', 'your-privacy'],
    ['MESSAGE_TOO_OLD', 'too-old'],
  ]) {
    const failure = new Error(name);
    assert.equal(app.readFailure(failure).read, true);
    await check('message-read-time', message, failure, {
      ok: true,
      read: null,
      date: null,
      code,
    });
  }
}

async function transcribe(app, store, { check, account, state }) {
  const key = app.transcriptLinkId(chat, message.id);
  const shape = {
    ok: true,
    transcriptionId,
    text: 'a',
    pending: true,
    trialRemains: 0,
    trialUntil: 500,
  };
  await check('transcribe', message, pending, shape);
  assert.equal((await store.get(key)).pending, true);
  await assert.rejects(account.rateTranscription(rating));
  const update = {
    ...message,
    transcriptionId,
    pending: false,
    text: final.text,
  };
  assert.equal(await app.transcriptWriter(store, update, now), true);
  assert.equal(await app.transcriptWriter(store, update, now), false);
  const saved = await store.get(key);
  assert.equal(saved.pending, false);
  assert.equal(saved.trialRemains, 0);
  assert.equal(saved.text, final.text);
  assert.deepEqual(await account.transcribeAudio(message), {
    ...shape,
    pending: false,
    text: final.text,
  });
  state.allowed = false;
  assert.deepEqual(await account.transcribeAudio(message), {
    ok: false,
    supported: false,
  });
  assert.equal(state.calls.length, 1);
  state.allowed = true;
  await assert.rejects(
    account.rateTranscription({ ...rating, transcriptionId: '99' })
  );
  assert.equal(state.calls.length, 1);
  await check('transcribe-rate', rating, true, { ok: true });
  const failed = { ok: false, error: 'failed', code: 'failed' };
  await check('transcribe-rate', rating, false, failed);
}

async function faults({ check }) {
  const failed = { ok: false, error: 'failed', code: 'failed' };
  await check(
    'transcribe',
    message,
    { ...final, transcription_id: undefined },
    failed
  );
  await check('message-read-time', message, {}, failed);
  await check('contact-statuses', {}, null, failed);
  for (const [error, code] of [
    ['PREMIUM_ACCOUNT_REQUIRED', 'premium'],
    ['FLOOD_WAIT', 'flood'],
    ['CHANNEL_PRIVATE', 'no-access'],
    ['MSG_ID_INVALID', 'not-found'],
    ['TRANSCRIPTION_FAILED', 'transcription-failed'],
  ]) {
    await check('transcribe', message, new Error(error), {
      ok: false,
      error,
      code,
    });
  }
}

async function baseline(app) {
  const env = {
    connection: { withPeer: (_client, _chat, run) => run(peer) },
    importer: () => ({ Api, helpers: { returnBigInt: BigInt } }),
  };
  let calls = 0;
  const original = app.createTranscribe(env, {
    userClient: () => ({
      invoke: () => {
        calls++;
        return false;
      },
    }),
  });
  assert.deepEqual(await original.rateTranscription(rating), { ok: true });
  assert.equal(calls, 1);
}

await workspace(async (install) => {
  const app = await modules(install);
  await baseline(app);
  for (const style of ['gramjs', 'teleproto']) {
    const store = storage(install, style);
    const test = setup(app, style, store);
    await permissions(app, test);
    await contacts(app, test);
    await faults(test);
    await transcribe(app, store, test);
    const reopened = setup(app, style, store);
    assert.equal(
      (await reopened.account.transcribeAudio(message)).text,
      final.text
    );
    assert.equal(reopened.state.calls.length, 0);
    console.log(
      style,
      'contact, read date and transcription contracts checked'
    );
  }
});
