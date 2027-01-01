// Only run the reviewed client construction block. The surrounding CLI starts
// services and owns credentials, polling, permissions and application jobs.
import { execFile } from 'node:child_process';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { isolatedJournal } from '../tests/fixtures/durability.js';
import { pinned, upstream } from './hive-source.mjs';

const execute = promisify(execFile);
const patch = resolve('docs/case-studies/issue-17/hive-mind.patch');
const me = { id: 9, username: 'helper_bot', is_bot: true };
const chat = { id: -1001234567890, type: 'supergroup' };
function update(id) {
  return {
    update_id: id,
    message: {
      chat,
      from: { id: 20 },
      text: '/queue',
      message_id: id + 14,
      is_topic_message: true,
      message_thread_id: 7,
      entities: [{ type: 'bot_command', offset: 0, length: 6 }],
    },
  };
}

async function clientFactory(dir, name, source) {
  const start = source.indexOf('const telegrafModule =');
  const end = source.indexOf('const handleUpdateError', start);
  assert.ok(start >= 0 && end > start);
  const snippet = source
    .slice(start, end)
    .replace('{ handlerTimeout:', '{ ...fixture, handlerTimeout:');
  const file = join(dir, `${name}.mjs`);
  await writeFile(
    file,
    `export async function create(use, fixture, {installHandlerWatchdog, DEFAULT_HANDLER_WARN_THRESHOLD_MS}) {
    const BOT_TOKEN = '9:fixture', TELEGRAM_HANDLER_TIMEOUT_MS = 5000;
    ${snippet}
    return { bot, handlerWatchdog };
  }`
  );
  return (await import(pathToFileURL(file).href)).create;
}

export async function verifyCutover(root, rev, register) {
  const cwd = join(root, rev);
  const dir = join(cwd, 'src/cli');
  await mkdir(dir, { recursive: true });
  const file = join(dir, 'telegram-bot.mjs');
  const original = await upstream(
    rev,
    'telegram-bot',
    rev === pinned
      ? '4a39b866e2107714646dc33fc5cc2b12045ba0ac6ad477dfaeaa0f85fe16f1c3'
      : '4658a2d09d2933f4de7ba8e65c36ce6a580f23683eca3784e429c47b461993da',
    'cli'
  );
  await writeFile(file, original);
  await symlink(resolve('.'), join(cwd, 'anygram'), 'junction');
  const watchdog = join(dir, 'watchdog.mjs');
  await writeFile(
    watchdog,
    await upstream(
      rev,
      'telegram/messages/telegram-handler-watchdog',
      'b458afbb649b4cc1b615937f258e913b83884139d01820382c5f244bb4487935'
    )
  );
  const hooks = await import(pathToFileURL(watchdog).href);
  const legacy = await clientFactory(
    dir,
    'legacy',
    await readFile(file, 'utf8')
  );
  await execute('git', ['apply', patch], { cwd });
  const migrated = await clientFactory(
    dir,
    'migrated',
    await readFile(file, 'utf8')
  );
  const replies = [];
  const durability = isolatedJournal();
  const api = {
    callApi(method, params) {
      assert.equal(method, 'sendMessage');
      assert.equal(params.chat_id, chat.id);
      assert.equal(params.message_thread_id, 7);
      assert.equal(params.text, 'Queue empty');
      const target =
        params.reply_parameters?.message_id ?? params.reply_to_message_id;
      assert.equal(target, 15 + replies.length);
      const value = {
        from: me,
        chat,
        message_thread_id: 7,
        message_id: 100 + replies.length,
        reply_to_message: { message_id: target },
        text: params.text,
      };
      replies.push({ method, params, value });
      return value;
    },
  };
  async function open(factory) {
    const { bot, handlerWatchdog } = await factory(
      (name) => {
        assert.equal(name, 'telegraf');
        return import('telegraf');
      },
      factory === migrated ? { durability, botInfo: me, api } : {},
      hooks
    );
    bot.botInfo = me;
    register(bot, {
      isOldMessage: () => false,
      isForwardedOrReply: () => false,
      isGroupChat: () => true,
      isTopicAuthorized: (c) => c.message.message_thread_id === 7,
      addBreadcrumb() {},
      getSolveQueue: () => ({ formatDetailedStatus: () => 'Queue empty' }),
      safeReply(c, text, options) {
        if (factory === migrated) {
          return c.reply(text, options);
        }
        return api.callApi('sendMessage', {
          chat_id: c.chat.id,
          text,
          ...options,
        });
      },
    });
    return {
      bot,
      check(handled) {
        const stats = handlerWatchdog.getStats();
        assert.equal(stats.handled, handled);
        assert.equal(stats.running, 0);
        assert.equal(stats.stalled, 0);
      },
    };
  }
  const before = await open(legacy);
  await before.bot.handleUpdate(update(1));
  before.check(1);
  assert.equal(replies.length, 1);
  const after = await open(migrated);
  assert.equal(
    await after.bot.recovery.importReceipt(update(1), {
      replies: [replies[0]],
    }),
    true
  );
  await after.bot.handleUpdate(update(1));
  after.check(0);
  await after.bot.handleUpdate(update(2));
  await after.bot.handleUpdate(update(2));
  after.check(1);
  const restarted = await open(migrated);
  await restarted.bot.handleUpdate(update(2));
  await restarted.bot.handleUpdate(update(3));
  restarted.check(1);
  assert.equal(replies.length, 3);
  await execute('git', ['apply', '--reverse', patch], { cwd });
  assert.deepEqual(new Uint8Array(await readFile(file)), original);
  const rollback = await open(
    await clientFactory(dir, 'rollback', await readFile(file, 'utf8'))
  );
  await rollback.bot.handleUpdate(update(4));
  rollback.check(1);
  assert.equal(replies.length, 4);
  console.log(rev, 'queue receipt import, replay, restart and rollback passed');
}
