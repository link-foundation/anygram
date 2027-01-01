// Execute unchanged routing middleware. Transport and journal decisions are inert.
import assert from 'node:assert/strict';
import { Composer, Context } from 'telegraf';
import { TelegrafComposer, TelegrafContext } from '../src/index.js';
import { pinned, observed, upstream, workspace } from './hive-source.mjs';

const latest = '494f274156ac6f9a67fa83983254a85938eeab83';
const revisions = {
  [pinned]: '3d7d678dc227f0be8a0f036cc5aeffd6048197c9e250026206ceccbbc00308c0',
  [observed]:
    '9d5e63d2bb185154929786823fae1c7bb9f082ccd4bdd43bde20e224bee141e8',
  [latest]: 'c04082cfda760b7b2a740c81113b05bcabc683b869f4d4d8ab3e9dea97d5c0f9',
};
const stubs = {
  'runtime/probe-deadline': 'export const boundedProbe = (_, read) => read();',
  'telegram/state/state-links':
    'export function createLinksStore(){throw new Error("Unexpected storage")}',
  'telegram/background-task':
    'export function runInBackground(){throw new Error("Unexpected task")}',
  'telegram/messages/telegram-message-filters':
    'export const isGroupChat = ctx => ["group", "supergroup"].includes(ctx.chat?.type);',
  'telegram/peer-discovery':
    'export function createTelegramPeerDiscovery(){throw new Error("Unexpected discovery")}',
  'telegram/rate-limit':
    'export const TELEGRAM_PRIORITY_LOW = 0, withTelegramRequestPriority = (_, read) => read();',
};
const me = { id: 123, username: 'helper_bot', is_bot: true };
const peer = { id: 456, username: 'hive_mind_bot', is_bot: true };
const chat = { id: -1001234567890, type: 'supergroup' };
const outcomes = {
  plain: 'dispatch',
  private: 'dispatch',
  addressed: 'dispatch',
  elsewhere: 'other bot',
  duplicate: 'duplicate',
  departed: 'dispatch',
  restricted: 'peer present',
  admin: 'peer present',
  partial: 'defer',
  mismatch: 'defer',
  flood: 'defer',
  incomplete: 'defer',
  lost: 'defer',
  asyncClaim: 'duplicate',
};
const election = {
  owner: 'dispatch',
  stale: 'stale',
  wait: 'defer',
  other: 'peer owns command',
  external: 'external peer',
  uncoordinated: 'defer',
};

function membership(name, log) {
  return {
    callApi(method, params, options) {
      log.push([
        method,
        params,
        options.signal instanceof globalThis.AbortSignal,
      ]);
      if (method === 'getChatAdministrators') {
        if (name === 'partial') {
          return [{}];
        }
        if (name === 'lost') {
          throw new Error('connection lost');
        }
        return name === 'admin' ? [{ user: peer }] : [];
      }
      if (method !== 'getChatMember') {
        throw new Error('unexpected read');
      }
      if (name === 'flood') {
        throw Object.assign(new Error('flood'), {
          response: { parameters: { retry_after: 7 } },
        });
      }
      if (name === 'mismatch') {
        return { user: me, status: 'left' };
      }
      if (name === 'incomplete') {
        return { user: peer, status: 'restricted' };
      }
      if (name === 'restricted') {
        return { user: peer, status: 'restricted', is_member: true };
      }
      return {
        user: peer,
        status: Object.hasOwn(election, name) ? 'member' : 'left',
      };
    },
  };
}

function context(Ctx, name, log) {
  const command =
    { addressed: '/limits@Helper_bot', elsewhere: '/limits@other' }[name] ??
    '/limits';
  const message = {
    message_id: 17,
    chat: name === 'private' ? { id: 9, type: 'private' } : chat,
    from: { id: 9 },
    text: `${command} —arg 🙂`,
    message_thread_id: name === 'private' ? undefined : 7,
    entities: [{ type: 'bot_command', offset: 0, length: command.length }],
  };
  const ctx = new Ctx({ update_id: 11, message }, membership(name, log), me);
  ctx.intake = {
    claim: () =>
      name === 'asyncClaim' ? Promise.resolve(false) : name !== 'duplicate',
    acknowledgeDuplicate: () => log.push(['duplicate']),
    defer: (after) => log.push(['defer', after]),
    reject: (reason) => log.push([reason]),
  };
  if (Object.hasOwn(election, name)) {
    ctx.intake.elect = (ids) => {
      log.push(['elect', ids]);
      return name;
    };
  }
  return ctx;
}

async function compare(install, Bot, Ctx, revision, name, expected) {
  const log = [];
  const bot = new Bot();
  install(bot, { configuredPeers: [{ source: chat.id, target: peer.id }] });
  const ctx = context(Ctx, name, log);
  await bot.middleware()(ctx, () =>
    log.push([
      'dispatch',
      ctx.message.message_id,
      ctx.message.message_thread_id,
    ])
  );
  const reads = !['private', 'addressed', 'elsewhere'].includes(name);
  if (reads) {
    assert.deepEqual(log.slice(0, 2), [
      ['getChatAdministrators', { chat_id: chat.id, return_bots: true }, true],
      ['getChatMember', { chat_id: chat.id, user_id: peer.id }, true],
    ]);
  }
  if (Object.hasOwn(election, name)) {
    assert.deepEqual(log[2], ['elect', [peer.id]]);
  }
  // Preserve both upstream defects as controls. Neither outcome is a policy approval.
  const unsafe =
    revision === pinned && ['incomplete', 'asyncClaim'].includes(name);
  const outcome = unsafe ? 'dispatch' : expected;
  if (outcome === 'stale') {
    assert.equal(log.at(-1)[0], 'elect');
  } else {
    assert.equal(log.at(-1)?.[0], outcome, `${revision} ${name}`);
  }
  if (name === 'flood') {
    assert.equal(log.at(-1)[1], 7000);
  }
  assert.equal(
    log.filter(([event]) => event === 'dispatch').length,
    Number(outcome === 'dispatch')
  );
  assert.equal(
    log.length,
    Number(reads) * 2 +
      Number(Object.hasOwn(election, name)) +
      Number(outcome !== 'stale')
  );
  return log;
}

await workspace(async (install) => {
  for (const [file, content] of Object.entries(stubs)) {
    await install(file, content);
  }
  for (const [revision, hash] of Object.entries(revisions)) {
    const source = await upstream(
      revision,
      'telegram/messages/telegram-command-routing',
      hash
    );
    const { installTelegramCommandRouting: register } = await import(
      await install(`telegram/messages/routing-${revision}`, source)
    );
    const cases = revision === pinned ? outcomes : { ...outcomes, ...election };
    for (const [name, expected] of Object.entries(cases)) {
      const original = await compare(
        register,
        Composer,
        Context,
        revision,
        name,
        expected
      );
      const actual = await compare(
        register,
        TelegrafComposer,
        TelegrafContext,
        revision,
        name,
        expected
      );
      assert.deepEqual(actual, original, name);
    }
    console.log(revision, Object.keys(cases).length, 'routing comparisons');
  }
});
