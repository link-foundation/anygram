// Exercise the actual registration, lookup, receipt checks and quota selection.
// No bot startup, credentials, database, provider requests or worker processes.
import assert from 'node:assert/strict';
import { Composer, Context, Telegram } from 'telegraf';
import {
  Telegram as MigratedTelegram,
  TelegrafComposer,
  TelegrafContext,
} from '../src/index.js';
import { pinned, observed, upstream, workspace } from './hive-source.mjs';

const sources = [
  [
    'telegram/commands/telegram-limits-command',
    'd8364a60d3497d9a1d5d876ca60923e3c85ef1aea944dd63c688696e8a491c55',
    'c38fb8367d8d050e8af1d0a1e86ebb4e651bb7818bf2eea93e3dc748738925b5',
  ],
  [
    'telegram/progress',
    '23048044971d7cfb3a47021dde77ce7df3bed823a71ac048e8431f15e27df2f1',
    '218e4140e87453b256cd15f27fa2f60521f3162aeb11bc7bf6d1f48b64f94d8d',
  ],
  [
    'telegram/state/receipt-proof',
    '5844ade9305b359d8a12b68d7b86549bffe541af2000c993c0fd671fa4f5bc10',
    '627e61b7f23f349e00a90c5cd3c27e923502d6dcbd173c6fcf2561f5cc4cd666',
  ],
];

const fixtures = {
  'telegram/messages/telegram-safe-reply': `
    export const safeReply=(ctx,...args)=>ctx.reply(...args),
      safeEditMessageText=(api,...args)=>api.editMessageText(...args),
      isTelegramMessageNotModifiedError=()=>false, TELEGRAM_TEXT_LIMIT=4096;
    export let safeSendMessage, buildTelegramFormattingFallbackText, stripTelegramMarkdown;`,
  'telegram/messages/telegram-markdown-validator':
    'export let parseTelegramLegacyMarkdown, renderProgressMarkdownV2;',
  'telegram/messages/telegram-markdown': 'export const escapeMarkdown=x=>x;',
  'telegram/messages/task-status': 'export let editTaskStatus, taskStatus;',
  'logging/sanitize/token-sanitization': 'export let sanitizeForPublication;',
  'network/policy': 'export const networkFailure=e=>({retry:e.retry});',
  'telegram/delivery': `export const deliveryContext={run:(_,task)=>task()}, deliveryId=()=>1,
    deliveryOutcome=()=>'unknown', recordDelivery=()=>{};`,
  'i18n/i18n':
    "export const t=key=>key, resolveLocaleFromTelegramCtx=()=>'en';",
  'limits/i18n': 'export const lt=key=>key;',
  'limits/index':
    "export const formatCodexLimitsSection=()=>'Codex', formatUsageMessage=(...args)=>args[6].join('\\n');",
  'limits/usage-limits-cache':
    'export const limitsAuthenticationExpired=()=>false;',
  'limits/unavailable': 'export let describeLimitsFailure;',
  'limits/visibility':
    'export const hasDisplayableClaudeLimits=()=>false, hasDisplayableCodexLimits=x=>x?.success;',
  'limits/window-format': 'export let formatGroupedLimitWindows;',
  'queue/work': "export const QUEUE_TOOLS=['codex','claude'];",
  'telegram/rate-limit':
    'export const getTelegramRateLimits=(_,id)=>({telegramRateLimit:id});',
  'telegram/limits-section':
    'export const formatTelegramLimitsSection=id=>"Telegram "+id;',
};

async function registration(install, rev) {
  for (const [path, first, later] of sources) {
    await install(
      `lib/${path}`,
      await upstream(rev, path, rev === pinned ? first : later)
    );
  }
  for (const [path, fixture] of Object.entries(fixtures)) {
    await install(`lib/${path}`, fixture);
  }
  const text = new globalThis.TextDecoder().decode(
    await upstream(
      rev,
      'telegram-bot',
      rev === pinned
        ? '4a39b866e2107714646dc33fc5cc2b12045ba0ac6ad477dfaeaa0f85fe16f1c3'
        : '4658a2d09d2933f4de7ba8e65c36ce6a580f23683eca3784e429c47b461993da',
      'cli'
    )
  );
  const start = text.indexOf("bot.command(\n  'limits',");
  const end = text.indexOf("bot.command(\n  'version',", start);
  assert.ok(start > 0 && end > start);
  const url = await install(
    'cli/limits',
    `
  import {runLookup} from '../lib/telegram/progress.mjs';
  import * as limits from '../lib/telegram/commands/telegram-limits-command.mjs';
  import {t,resolveLocaleFromTelegramCtx} from '../lib/i18n/i18n.mjs';
  const {parseLimitsOptions,formatTelegramLimitsMessage}=limits;
  export function register(bot,{detach,isOldMessage,isForwardedOrReply,_isGroupChat,isTopicAuthorized,delegation,getAllCachedLimits,launchAbortController}){
    const addBreadcrumb=()=>{}, VERBOSE=false, buildAuthErrorMessage=()=>'denied', getSolveQueue=()=>({formatStatus:()=>'Queue'});
    ${text.slice(start, end)}
  }`
  );
  return (await import(url)).register;
}

const ignore = ['elsewhere', 'old', 'forwarded', 'duplicate', 'aborted'];
const scenarios = [
  ...ignore,
  'plain',
  'addressed',
  'private',
  'denied',
  'resume',
  'remote',
  'filtered',
  'invalid',
  'retry',
  'failed',
  'lostEdit',
  'wrongTopic',
  'durable',
];
const chatId = -1001234567890;
async function run(register, Bot, Ctx, scenario) {
  const trace = [];
  const bot = new Bot();
  const word =
    { addressed: '/limits@Helper_bot', elsewhere: '/limits@other' }[scenario] ??
    '/limits';
  const text =
    word +
    ({ filtered: ' codex --detailed', invalid: ' --bad' }[scenario] ?? '');
  const chat =
    scenario === 'private'
      ? { id: 20, type: 'private' }
      : { id: chatId, type: 'supergroup' };
  const me = { id: 9, is_bot: true, username: 'helper_bot' };
  const message = {
    chat,
    from: { id: 20 },
    text,
    message_id: 15,
    date: 1700000000,
    entities: [{ type: 'bot_command', offset: 0, length: word.length }],
    ...(scenario !== 'private' && {
      message_thread_id: 7,
      is_topic_message: true,
    }),
  };
  const card = {
    chat,
    from: me,
    message_id: 45,
    message_thread_id: 7,
    reply_to_message: { message_id: 15 },
  };
  const api =
    Bot === Composer
      ? new Telegram('')
      : new MigratedTelegram('', {
          api: {
            callApi() {
              throw new Error('unexpected network call');
            },
          },
        });
  api.callApi = (method, payload) => {
    const {
      chat_id: id,
      message_id: target,
      inline_message_id: inline,
      text: body,
      ...extra
    } = JSON.parse(JSON.stringify(payload));
    if (method === 'sendMessage') {
      trace.push(['send', id, body, extra]);
      return { ...card, text: body };
    }
    assert.equal(method, 'editMessageText');
    trace.push(['edit', id, target, inline, body, extra]);
    if (scenario === 'lostEdit') {
      throw new Error('disconnected');
    }
    return {
      ...card,
      message_id: target,
      text: body,
      message_thread_id: scenario === 'wrongTopic' ? 8 : 7,
    };
  };
  const ctx = new Ctx({ update_id: 1, message }, api, me);
  ctx.intake = {
    beginLookup: () => scenario !== 'duplicate',
    resumeLookup: scenario === 'resume',
    notice: () => (scenario === 'resume' ? 46 : undefined),
    lookupProgress: (id) => trace.push(['progress', id]),
    waitLookup: (ms) => trace.push(['wait', ms]),
    ...(scenario === 'durable' && {
      deliverResult: (id, result, signal) => {
        trace.push(['deliver', id, result, signal.aborted]);
        return true;
      },
    }),
  };
  const launchAbortController = new globalThis.AbortController();
  if (scenario === 'aborted') {
    launchAbortController.abort();
  }
  let result;
  register(bot, {
    detach: (fn) => async (target) => {
      result = await fn(target);
    },
    launchAbortController,
    isOldMessage: () => scenario === 'old',
    isForwardedOrReply: () => scenario === 'forwarded',
    _isGroupChat: (target) => target.chat.type === 'supergroup',
    isTopicAuthorized: () => scenario !== 'denied',
    delegation: {
      remoteOnly: scenario === 'remote',
      view: (q) => q,
      limits: (...args) => {
        trace.push(['remote', ...args]);
        return 'Remote';
      },
    },
    getAllCachedLimits(...args) {
      trace.push(['local', ...args]);
      if (scenario === 'retry') {
        throw Object.assign(new Error('busy'), {
          retry: true,
          response: { parameters: { retry_after: 7 } },
        });
      }
      if (scenario === 'failed') {
        throw new Error('unavailable');
      }
      return { codex: { success: true } };
    },
  });
  await bot.middleware()(ctx, async () => {});
  return { trace, result };
}

function verify({ trace, result }, scenario, rev) {
  if (ignore.includes(scenario)) {
    return assert.deepEqual(trace, []);
  }
  const names = trace.map(([name]) => name);
  if (['denied', 'private'].includes(scenario)) {
    assert.deepEqual(names, ['send']);
    assert.equal(
      trace[0][2],
      scenario === 'private' ? 'telegram.limits_only_in_groups' : 'denied'
    );
    assert.equal(trace[0][3].reply_to_message_id, 15);
    return;
  }
  const resumed = scenario === 'resume';
  const id = resumed ? 46 : 45;
  const usage = scenario === 'invalid' && rev !== pinned;
  const last = { retry: 'wait', durable: 'deliver' }[scenario] ?? 'edit';
  assert.deepEqual(names, [
    ...(resumed ? [] : ['send']),
    'progress',
    ...(usage ? [] : [scenario === 'remote' ? 'remote' : 'local']),
    last,
  ]);
  if (!resumed) {
    assert.equal(trace[0][1], chatId);
    assert.equal(trace[0][2], 'telegram.fetching_limits');
    assert.equal(trace[0][3].message_thread_id, 7);
    assert.equal(trace[0][3].reply_to_message_id, 15);
  }
  assert.deepEqual(trace[resumed ? 0 : 1], ['progress', id]);
  if (scenario === 'filtered' && rev !== pinned) {
    assert.deepEqual(trace.at(-2), [
      'local',
      false,
      { tool: 'codex', detailed: true, chatId },
    ]);
  }
  verifyFinal(trace.at(-1), { last, id, result, usage, scenario, rev });
}

function verifyFinal(final, { last, id, result, usage, scenario, rev }) {
  if (last === 'wait') {
    return assert.deepEqual(final, ['wait', 7000]);
  }
  if (last === 'deliver') {
    assert.equal(final[1], id);
    assert.match(final[2], /Codex/u);
    assert.equal(final[3], false);
    return;
  }
  assert.deepEqual(final.slice(1, 4), [chatId, id, undefined]);
  assert.equal(final[5].message_thread_id, 7);
  assert.equal(result, !['wrongTopic', 'lostEdit'].includes(scenario));
  if (usage) {
    assert.equal(final[4], '/limits [tool] [--detailed]');
  } else if (scenario === 'failed') {
    assert.equal(final[4], 'telegram.failure_limits');
  } else if (scenario === 'remote') {
    assert.equal(
      final[4],
      rev === pinned ? 'Remote' : `Remote\n\nTelegram ${chatId}`
    );
  } else {
    assert.match(final[4], /Codex[\s\S]*Queue/u);
  }
}

for (const rev of [
  pinned,
  observed,
  '494f274156ac6f9a67fa83983254a85938eeab83',
]) {
  await workspace(async (install) => {
    const register = await registration(install, rev);
    for (const scenario of scenarios) {
      const original = await run(register, Composer, Context, scenario);
      const migrated = await run(
        register,
        TelegrafComposer,
        TelegrafContext,
        scenario
      );
      assert.deepEqual(migrated, original, scenario);
      verify(migrated, scenario, rev);
    }
    console.log(rev, scenarios.length, 'limits comparisons passed');
  });
}
