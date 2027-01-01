// Compare the real Hive Mind command registration and splitter without
// connecting a bot, spawning a process or loading the application database.
import { Composer, Context } from 'telegraf';
import { TelegrafComposer, TelegrafContext } from '../src/index.js';
import { commandArguments } from '../examples/hive-mind.mjs';
import assert from 'node:assert/strict';
import { pinned, observed, upstream, workspace } from './hive-source.mjs';

import { verifyCutover } from './hive-cutover.mjs';

const revisions = {
  '494f274156ac6f9a67fa83983254a85938eeab83':
    'ad73b150821feaac9c0a349d9c291504ed796741232f05f3c41dabed3dce4205',
  [pinned]: '6142a7ce6819eb0dfd4d87ae5d81e8a87e7d10e0345c4b98336f07766ba996ad',
  [observed]:
    'ad73b150821feaac9c0a349d9c291504ed796741232f05f3c41dabed3dce4205',
};

const scenarios = [
  'plain',
  'addressed',
  'elsewhere',
  'old',
  'forwarded',
  'private',
  'denied',
  'membership',
  'long',
];
const me = { id: 9, username: 'helper_bot' };
async function run(register, Bot, Ctx, scenario, revision) {
  const replies = [];
  const bot = new Bot();
  const word =
    { addressed: '/QUEUE@Helper_Bot', elsewhere: '/queue@other' }[scenario] ??
    '/queue';
  const message = {
    chat:
      scenario === 'private'
        ? { id: 20, type: 'private' }
        : { id: -1001234567890, type: 'supergroup' },
    from: { id: 20 },
    text: word,
    message_id: 15,
    message_thread_id: scenario === 'private' ? undefined : 7,
    entities: [{ type: 'bot_command', offset: 0, length: word.length }],
  };
  const ctx = new Ctx({ update_id: 1, message }, {}, me);
  const membership = { pending: 2, retry: 5000 };
  if (scenario === 'membership') {
    ctx.intake = {
      membership: () =>
        revision === pinned ? membership : Promise.resolve(membership),
    };
  }
  const rows = Array.from({ length: 500 }, (_, i) => `• project#${i}`);
  const report =
    scenario === 'long'
      ? ['*codex*', '  *Pending* (500):', ...rows].join('\n')
      : 'Queue empty';
  let reads = 0;
  register(bot, {
    isOldMessage: () => scenario === 'old',
    isForwardedOrReply: () => scenario === 'forwarded',
    isGroupChat: (c) => c.chat.type === 'supergroup',
    isTopicAuthorized: (c) =>
      scenario !== 'denied' && c.message.message_thread_id === 7,
    addBreadcrumb() {},
    getSolveQueue() {
      reads++;
      return { formatDetailedStatus: () => report };
    },
    safeReply(c, body, options) {
      assert.equal(c, ctx);
      assert.equal(options.message_thread_id, message.message_thread_id);
      assert.equal(options.reply_to_message_id, 15);
      assert.ok(body.length <= 4096);
      replies.push(body);
    },
  });
  await bot.middleware()(ctx, async () => {});
  assert.equal(
    reads,
    Number(['plain', 'addressed', 'membership', 'long'].includes(scenario))
  );
  if (scenario === 'long') {
    assert.ok(replies.length > 1);
    assert.match(replies[1], /^\*codex\* \(continued\)\n {2}\*Pending\*/);
    assert.deepEqual(
      replies
        .join('\n')
        .split('\n')
        .filter((line) => line.startsWith('•')),
      rows
    );
  } else if (scenario === 'membership') {
    assert.deepEqual(replies, [
      'Membership checks pending 2 · next check 1970-01-01T00:00:05.000Z\nQueue empty',
    ]);
  } else if (scenario === 'private' || scenario === 'denied') {
    assert.equal(replies.length, 1);
    assert.match(
      replies[0],
      scenario === 'private' ? /group chats/ : /not authorized/
    );
  } else {
    assert.deepEqual(replies, reads ? [report] : []);
  }
  return replies;
}

await workspace(async (install, parser, root) => {
  await install('i18n/i18n', 'export const t = key => key;');
  await install('limits/i18n', 'export const lt = () => "continued";');
  await install(
    'telegram/messages/telegram-safe-reply',
    `
    export const TELEGRAM_TEXT_LIMIT = 4096;
    export function safeReply() { throw new Error("Unexpected network path"); }
    export function splitTelegramMessageText() { throw new Error("Unexpected hard split"); }
  `
  );
  const { parseTelegramCommandPrefix } = await import(parser);
  for (const gap of [' ', '\u200b \u2060', '\n', '\u0085']) {
    const name = '/solve@Helper_Bot';
    const text = `${name}${gap}—tool 🙂`;
    const { length } = parseTelegramCommandPrefix(text);
    const entities = [{ type: 'bot_command', offset: 0, length: name.length }];
    assert.deepEqual(commandArguments({ text, entities }), {
      args: text.slice(length),
      offset: length,
    });
  }
  await install(
    'telegram/solve/queue-status-split',
    await upstream(
      pinned,
      'telegram/solve/queue-status-split',
      '2b2ee79723784f4bbdbd35c06b2fa2fd600303ba331d8c3d4b669231c82c091f'
    )
  );
  for (const [rev, digest] of Object.entries(revisions)) {
    const url = await install(
      `telegram/solve/${rev}`,
      await upstream(rev, 'telegram/solve/queue-command', digest)
    );
    const { registerSolveQueueCommand: register } = await import(url);
    for (const scenario of scenarios) {
      const original = await run(register, Composer, Context, scenario, rev);
      const migrated = await run(
        register,
        TelegrafComposer,
        TelegrafContext,
        scenario,
        rev
      );
      assert.deepEqual(migrated, original);
      console.log(rev, scenario, migrated.length);
    }
    await verifyCutover(root, rev, register);
  }
});
