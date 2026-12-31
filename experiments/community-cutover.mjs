// Rehearse a single-owner handoff with a synthetic bot and an account reader.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { TelegramBot } from '../src/index.js';
import {
  communityFixture,
  communityStore,
} from '../tests/fixtures/community-harness.js';

const execute = promisify(execFile);
const id = -1000000000007;
const channel = { id, type: 'channel', username: 'community_posts' };
const origin = { chat: { id: 1001 }, from: { id: 1, username: 'user_1' } };
const callback = {
  update_id: 102,
  callback_query: {
    id: 'lift',
    from: origin.from,
    message: { ...origin, message_id: 3 },
    data: 'lift_message',
  },
};
const text = (update_id, body) => ({
  update_id,
  message: { ...origin, text: body, message_id: update_id + 10 },
});

async function legacy() {
  const old = await communityFixture({ migrated: false });
  await old.callback(1);
  await old.callback(2);
  await old.text(3, 'unrelated');
  await old.callback(1);
  await old.text(1, 'duplicate');
  assert.deepEqual(
    old.posts().map((c) => c.params.text),
    ['unrelated\n\n@user_1', 'unrelated\n\n@user_2', 'duplicate\n\n@user_1']
  );
  await old.callback(1, 'lift_message');
  assert.equal(
    old.calls.filter((c) => c.method === 'answerCallbackQuery').length,
    0
  );
  assert.equal(old.posts().at(-1).method, 'deleteMessage');
  assert.equal(old.posts().at(-1).params.message_id, 5);
}

function service(store, updates, effects) {
  let connected = false;
  const api = {
    callApi(method, params) {
      assert(connected);
      switch (method) {
        case 'getMe':
          return { id: 99, is_bot: true, username: 'fixture_bot' };
        case 'getChat':
          return channel;
        case 'getChatMember':
          return { user: { id: 99 }, status: 'creator' };
        case 'getUpdates':
          return updates;
        case 'answerCallbackQuery':
          return true;
        case 'sendMessage':
          if (params.chat_id === id) {
            effects.push(params.text);
          } else {
            assert.equal(params.chat_id, '1001');
          }
          return { message_id: 10, chat: channel, text: params.text };
        case 'deleteMessage':
          assert.equal(params.chat_id, id);
          assert.equal(JSON.parse(store.value).users[1].postId, 10);
          effects.push(params.message_id);
          return true;
        default:
          assert.fail(method);
      }
    },
  };
  return {
    store,
    readToken: (path) => {
      assert.equal(path, 'token');
      return '12345:abcdefghijklmnopqrstuvwxyz_123456';
    },
    createBot: ({ token }) =>
      new TelegramBot(token, { durability: false, api }),
    createAccount: () => ({
      async run(work) {
        connected = true;
        try {
          await work({
            searchMessages(handle, query) {
              assert.equal(handle, '@community_posts');
              assert.equal(query, '@user_1');
              return [
                {
                  id: 5,
                  peer_id: { _: 'peerChannel', channel_id: 7n },
                  message: 'old\n\n@user_1',
                },
              ];
            },
          });
        } finally {
          connected = false;
        }
      },
    }),
    polling: { maxPolls: 1, timeout: 0 },
    writeError: assert.fail,
  };
}

async function verify(run) {
  const store = communityStore();
  store.value = JSON.stringify({
    version: 1,
    users: { 1: { postId: 5, postUsername: 'user_1' } },
  });
  const effects = [];
  const args = [`--channel-id=${id}`];
  const batch = [text(101, '/start'), callback, text(103, 'replacement')];
  for (const updates of [batch, [callback, text(104, 'duplicate')]]) {
    const result = await run(args, service(store, updates, effects));
    assert.equal(result.exitCode, 0);
    assert.deepEqual(effects, ['replacement\n\n@user_1', 5]);
    const state = JSON.parse(store.value);
    assert.equal(state.channelId, id);
    assert.equal(state.users[1].pending, undefined);
    assert.equal(state.users[1].postId, 10);
  }
}

await legacy();
const source = await readFile(
  'docs/case-studies/issue-1/data/community-posts-index.js'
);
const cwd = await mkdtemp(join(tmpdir(), 'anygram-community-'));
try {
  const patch = resolve('docs/case-studies/issue-17/community.patch');
  const original = join(cwd, 'index.js');
  await writeFile(original, source);
  await execute('git', ['apply', patch], { cwd });
  await symlink(resolve('.'), join(cwd, 'anygram'), 'junction');
  const entry = join(cwd, 'anygram-community.mjs');
  const help = await execute(process.execPath, [entry, '--help'], {
    cwd,
    env: {},
  });
  assert.match(help.stdout, /--channel-id/);
  assert.equal(help.stderr, '');
  const { run } = await import(pathToFileURL(entry).href);
  await verify(run);
  await execute('git', ['apply', '--reverse', patch], { cwd });
  await rm(join(cwd, 'anygram'));
  assert.deepEqual(await readdir(cwd), ['index.js']);
  assert.deepEqual(await readFile(original), source);
  console.log(
    'Community legacy behavior, migration, restart and rollback verified.'
  );
} finally {
  await rm(cwd, { recursive: true, force: true });
}
