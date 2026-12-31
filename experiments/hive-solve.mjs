// Run only the digest-checked registration, handler and parser. Hive Mind
// retains the launch decision. No process, session or Git host is connected.
import assert from 'node:assert/strict';
import { Composer, Context } from 'telegraf';
import { TelegrafComposer, TelegrafContext } from '../src/index.js';
import {
  pinned,
  observed,
  upstream,
  workspace,
  installSolveParser,
} from './hive-source.mjs';

const aliases = [
  'claude',
  'codex',
  'opencode',
  'agent',
  'qwen',
  'gemini',
  'antigravity',
  'agy',
];
const commands = ['solve', 'do', 'continue', ...aliases];
const ignored = ['elsewhere', 'old', 'forwarded'];
const errors = {
  private: 'telegram.solve_only_in_groups',
  denied: 'permission',
  stopped: 'stopped',
  disabled: 'telegram.solve_disabled',
  noLink: 'telegram.no_github_link_in_reply',
};
const scenarios = [
  ...commands,
  ...ignored,
  ...Object.keys(errors),
  'addressed',
  'hidden',
  'batch',
  'partial',
  'transient',
  'group',
];
const issue = 'https://github.com/example/project/issues/1';
const pull = 'https://github.com/example/project/pull/2';
const forum = { id: -1001234567890, type: 'supergroup' };

async function handler(rev, install, parser) {
  await installSolveParser(rev, install, parser);
  const cli = new globalThis.TextDecoder().decode(
    await upstream(
      rev,
      'telegram-bot',
      rev === pinned
        ? '4a39b866e2107714646dc33fc5cc2b12045ba0ac6ad477dfaeaa0f85fe16f1c3'
        : '4658a2d09d2933f4de7ba8e65c36ce6a580f23683eca3784e429c47b461993da',
      'cli'
    )
  );
  const body = cli.match(
    /^async function handleSolveCommand\(ctx\) \{[\s\S]*?^\}$/mu
  )?.[0];
  const registration = cli.match(
    /^const detachedSolveCommand = detach\(handleSolveCommand\);[\s\S]*?^\);/mu
  )?.[0];
  assert.ok(body && registration);
  await install(
    'lib/telegram/solve/batch',
    await upstream(
      rev,
      'telegram/solve/batch',
      rev === pinned
        ? 'fa67cc2409519366ab37167d8e5f9b897ffefae86f32a21a429e7f0a4a9741f6'
        : '0e394f0e03f45cdc973ce747f59e8a52064a6412ffde87497d83d6e1917b8b6c'
    )
  );
  await install('lib/i18n/i18n', 'export const t=key=>key;');
  await install(
    'lib/telegram/messages/telegram-markdown',
    'export const escapeMarkdown=String;'
  );
  await install(
    'lib/logging/sanitize/credential-sanitization-core',
    'export const sanitizeCredentialText=String;'
  );
  const module = await import(
    await install(
      'lib/telegram/solve/isolated',
      `
    import { SOLVE_COMMAND_NAMES, getSolveCommandNameFromText, getSolveToolAliasFromText, parseCommandArgs } from './command.mjs';
    import { planSolveTargets, runSolveBatch as runBatch } from './batch.mjs';
    export { SOLVE_COMMAND_NAMES, applySolveToolAlias } from './command.mjs';
    export function register(bot,hooks) {
      const { solveEnabled, isOldMessage, isTopicAuthorized, isChatStopped, launchSolveTarget, parseGitHubUrl, getCommandUrlArg } = hooks;
      const VERBOSE=false, SHOW_LIMITS_ENABLED=false, BATCH_RESPECT_BLOCKERS=false, SOLVE_RESPECT_BLOCKERS=false;
      const detach=fn=>fn, addBreadcrumb=()=>{}, resolveLocaleFromTelegramCtx=()=>'ru', t=key=>key;
      const isForwarded=ctx=>ctx.message.forward_date, _isGroupChat=ctx=>['group','supergroup'].includes(ctx.chat.type);
      const buildAuthErrorMessage=()=>'permission', getStoppedChatRejectMessage=()=>'stopped';
      const safeReply=(ctx,text,extra)=>ctx.reply(text,extra), normalizeRouting=args=>args;
      const handleShowLimitsFlag=({args})=>({args,showLimits:false}), extractRespectBlockersFlag=args=>({args});
      const AFTER_COMMAND_NAMES=[], getDependencyCommandMode=()=>null, createSolveYargsConfig=null;
      const cleanNonPrintableChars=String, mentionsGitHubHost=word=>word.startsWith('https://github.com/');
      const admissionProgress=ctx=>({finish:text=>safeReply(ctx,text,{reply_to_message_id:ctx.message.message_id})});
      const runSolveBatch=options=>runBatch({...options, sleep:()=>{}, pickDelayMs:()=>0});
      ${body}
      ${registration}
    }
  `
    )
  );
  assert.deepEqual(module.SOLVE_COMMAND_NAMES, commands);
  return module;
}

function messageFor(scenario) {
  const word = commands.includes(scenario)
    ? `/${scenario}`
    : ({ addressed: '/AGY@Helper_Bot', elsewhere: '/solve@OtherBot' }[
        scenario
      ] ?? '/solve');
  const chat =
    { private: { id: 20, type: 'private' }, group: { id: -21, type: 'group' } }[
      scenario
    ] ?? forum;
  const reply = ['hidden', 'noLink'].includes(scenario);
  const targets = ['batch', 'partial'].includes(scenario)
    ? [issue, pull, issue]
    : [issue];
  const args = [
    ...(reply ? [] : targets),
    '—tool old --tool=ignored',
    '--note "🙂 one"',
  ].join('\u2003');
  return {
    message_id: 15,
    date: 1700000000,
    from: { id: 20 },
    chat,
    ...(chat === forum && { message_thread_id: 7, is_topic_message: true }),
    ...(reply && {
      reply_to_message: {
        message_id: 14,
        caption: 'link',
        caption_entities:
          scenario === 'hidden'
            ? [{ type: 'text_link', offset: 0, length: 4, url: issue }]
            : [],
      },
    }),
    ...(scenario === 'forwarded' && { forward_date: 10 }),
    text: `${word}\u200b ${args}`,
    entities: [{ type: 'bot_command', offset: 0, length: word.length }],
  };
}

async function run(module, Bot, Ctx, scenario) {
  const trace = [];
  const bot = new Bot();
  const message = messageFor(scenario);
  const ctx = new Ctx(
    { update_id: 1, message },
    {
      webhookReply: false,
      callApi() {
        throw new Error('Unexpected transport call');
      },
      sendMessage(id, text, extra) {
        trace.push([
          'reply',
          id,
          extra?.message_thread_id,
          extra?.reply_to_message_id,
          text,
        ]);
        return { chat: message.chat, message_id: 40 };
      },
    },
    { id: 9, username: 'helper_bot' }
  );
  module.register(bot, {
    solveEnabled: scenario !== 'disabled',
    isOldMessage: () => scenario === 'old',
    isChatStopped: () => scenario === 'stopped',
    isTopicAuthorized() {
      if (scenario === 'transient') {
        throw new Error('lookup unavailable');
      }
      return scenario !== 'denied';
    },
    getCommandUrlArg: (args) => args.find((word) => word === issue),
    parseGitHubUrl: (word) => ({
      valid: [issue, pull].includes(word),
      canonical: word,
      type: word === issue ? 'issue' : 'pull',
    }),
    launchSolveTarget(target, args, options) {
      trace.push([
        'launch',
        target.chat.id,
        target.message.message_thread_id,
        target.from.id,
        options.solveLocale,
        options.solveCommandName,
        module.applySolveToolAlias(args, options.solveToolAlias),
      ]);
      if (scenario === 'partial' && args[0] === issue) {
        throw new Error('inert failure');
      }
      return { started: true };
    },
  });
  const dispatch = () => bot.middleware()(ctx, async () => {});
  if (scenario === 'transient') {
    await assert.rejects(dispatch, /lookup unavailable/u);
  } else {
    await dispatch();
  }
  return trace;
}

function expected(scenario) {
  if (ignored.includes(scenario) || scenario === 'transient') {
    return [];
  }
  const { chat, message_thread_id: topic } = messageFor(scenario);
  const reply = (text) => [
    'reply',
    chat.id,
    topic,
    scenario === 'disabled' ? undefined : 15,
    text,
  ];
  if (errors[scenario]) {
    return [reply(errors[scenario])];
  }
  const command = commands.includes(scenario)
    ? scenario
    : scenario === 'addressed'
      ? 'agy'
      : 'solve';
  const alias = command === 'agy' ? 'antigravity' : command;
  const args = aliases.includes(command)
    ? ['--note', '🙂 one', '--tool', alias]
    : ['--tool', 'old', '--tool=ignored', '--note', '🙂 one'];
  const launch = (url) => [
    'launch',
    chat.id,
    topic,
    20,
    'ru',
    command,
    [url, ...args],
  ];
  const result = [launch(issue)];
  if (['batch', 'partial'].includes(scenario)) {
    result.push(launch(pull));
  }
  if (scenario === 'partial') {
    result.push(reply('telegram.solve_batch_summary'));
  }
  return result;
}

for (const rev of [
  pinned,
  observed,
  '494f274156ac6f9a67fa83983254a85938eeab83',
]) {
  await workspace(async (install, parser) => {
    const module = await handler(rev, install, parser);
    for (const scenario of scenarios) {
      const original = await run(module, Composer, Context, scenario);
      const migrated = await run(
        module,
        TelegrafComposer,
        TelegrafContext,
        scenario
      );
      assert.deepEqual(migrated, original, scenario);
      assert.deepEqual(migrated, expected(scenario), scenario);
    }
    console.log(rev, scenarios.length, 'solve comparisons passed');
  });
}
