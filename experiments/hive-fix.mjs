// Import only command parsing and registration. No child processes or bot startup.
import assert from 'node:assert/strict';
import { Composer, Context } from 'telegraf';
import { TelegrafComposer, TelegrafContext } from '../src/index.js';
import { pinned, observed, upstream, workspace } from './hive-source.mjs';

const files = [
  [
    'telegram/commands/telegram-fix-command',
    '24420ff48f37883227e356d59f9bf9ee94c4f57cf8c19934cf16c53f67ee34e3',
    '42f2a22c987c67a22674117aa884004dcdf440cbd220e8ee48dfead89ad1d41d',
  ],
  [
    'telegram/commands/telegram-fix-args',
    '2f1e3d12523916c4fb01e3c93f9ee774b417e1a97858631011a546533ba88b82',
    'b93739a808e7ad12b647a43edc34978e08d07ff7ac8c4394da799ea6e5bf6437',
  ],
  [
    'telegram/solve/command',
    'f4ba759a0f3a6490d3a30d602c6f2b4f194fb7141d822915c1d4d432d1bc135b',
    'dd5f6725a80b7d3a2820380a9bbee7b808c22777deb75b5743a14ab8eed289a7',
  ],
  [
    'cli/fix/args',
    '326e07e71a26967922f1ecb84473560c4cc182e2959484af13c9a7d0c566025c',
    '374f317c2a181760ebfaf41959a6ec44608b02ff93e7aab8b1810bd69c9c8cbd',
  ],
  [
    'cli/argument-normalization',
    '120ccf704a9d628000e05cab53db96acde3910df67837b2143b7da2afffb5215',
    '16082371f641e78d7a5f228ee37de2e8dc7307e7cf69ba202adcec1979469aca',
  ],
  [
    'cli/args-overrides',
    '6767dffe2d350a5665162e9d5be28413da0168b867501657d3730b2cbeb8e542',
    'a173b3986ff040671971d2ed949b93db0e01bbbaa50efc0fa5444c00e7861067',
  ],
  [
    'cli/option-suggestions',
    'e81c147e9ba613ee243753f86e07cf4e2c9223850b6e05e15553f5dc99901857',
    'e81c147e9ba613ee243753f86e07cf4e2c9223850b6e05e15553f5dc99901857',
  ],
  [
    'git-hosting/hosts',
    '6bfe838218c40974eabde40c7f179dc46b59f9b1d9f247f471a01f5af8ad4333',
    '70404016160f6b960450e5ef21ed78f1dcf411adabdee8918d7c32def1335ecb',
  ],
  [
    'cli/option-forwarding',
    null,
    '4ce6d8e98c99df214edb2a66b2974ae22e84753d1d0ebbe6963760a2578d5778',
  ],
];
const fixtures = {
  'lib/telegram/progress': `
   export const beginProgress=(ctx,text,options,reply)=>reply(ctx,text,{...options,reply_to_message_id:ctx.message.message_id});
   export const beginTaskProgress=beginProgress;`,
  'lib/telegram/buildUserMention':
    'export const buildUserMention=({user})=>"user "+user.id;',
  'lib/cli/arguments': 'export const getLinoYargsFactory=()=>()=>({});',
  'lib/cli/solve/config': `
   export {detectMalformedFlags} from '../option-suggestions.mjs';
   export const createYargsConfig=()=>({
    exitProcess(){return this},showHelpOnFail(){return this},fail(){return this},
    parse(args){if(args.length!==1)throw Error("Unexpected solve option");return {}}
   })`,
  'lib/cli/solve/forwarded-args':
    'export const SOLVE_CLI_OPTION_DEFINITIONS={};',
  'lib/runtime/errors/input-diagnostics':
    'export const enhanceArgumentError=e=>e;',
  'orchestrator/lib/options': 'export const normalizeRouting=args=>args;',
  'lib/telegram/messages/telegram-command-args': `
   export const getCommandTool=()=>'codex', validateRuntimeModelInArgs=()=>null,
     injectLanguageIfMissing=(args,locale)=>locale?[...args,'--language',locale]:args;`,
  'lib/telegram/messages/telegram-markdown':
    'export const escapeMarkdown=String, escapeMarkdownKeepingCodeSpans=String;',
  'lib/telegram/messages/telegram-safe-reply':
    'export const safeReply=(ctx,text,opts)=>ctx.reply(text,opts);',
  'lib/telegram/isolation': `
   export const extractIsolationFromArgs=args=>({
     filteredArgs:args.filter(arg=>!arg.startsWith('--isolation=')),
     backend:args.find(arg=>arg.startsWith('--isolation='))?.split('=')[1]
   }), isValidPerCommandIsolation=value=>value==='docker';`,
  'lib/logging/work-session-formatting':
    'export const formatStartingWorkSessionMessage=({infoBlock})=>infoBlock;',
};

const skip = ['elsewhere', 'old', 'forwarded', 'reply'];
const refused = {
  disabled: /disabled/u,
  private: /only works in group/u,
  denied: /permission/u,
  stopped: /stopped/u,
  missing: /Missing repository/u,
  nextLine: /Missing repository/u,
  issue: /Missing repository/u,
  conflict: /one mode/u,
  typo: /Did you mean/u,
  isolation: /Invalid --isolation/u,
};
const scenarios = [
  ...skip,
  ...Object.keys(refused),
  'plain',
  'addressed',
  'delegated',
  'unicode',
  'override',
];
const chatId = -1001234567890;
const url = 'https://github.com/example/project';

function update(scenario) {
  const word =
    { addressed: '/FIX@Helper_Bot', elsewhere: '/fix@other' }[scenario] ??
    '/fix';
  const args =
    {
      missing: '',
      issue: `${url}/issues/1`,
      nextLine: '—update-all-dependencies\nexample/project',
      unicode: '—update-all-dependencies\u2003"example/project"',
      isolation: 'example/project --isolation=no',
      typo: 'example/project --ci-de',
      conflict: 'example/project --ci-cd --all',
      override: 'example/project --isolation=docker',
    }[scenario] ?? 'example/project';
  return {
    update_id: 1,
    message: {
      message_id: 15,
      date: 1700000000,
      chat:
        scenario === 'private'
          ? { id: 20, type: 'private' }
          : { id: chatId, type: 'supergroup' },
      from: { id: 20, username: 'example' },
      text: `${word} ${args}`,
      entities: [{ type: 'bot_command', offset: 0, length: word.length }],
      ...(scenario !== 'private' && {
        message_thread_id: 7,
        is_topic_message: true,
      }),
      ...(scenario === 'reply' && { reply_to_message: { message_id: 14 } }),
      ...(scenario === 'forwarded' && { forward_date: 1 }),
    },
  };
}

async function run(register, Bot, Ctx, scenario) {
  const trace = [];
  const bot = new Bot();
  const ctx = new Ctx(
    update(scenario),
    {
      webhookReply: false,
      callApi() {
        throw new Error('unexpected request');
      },
      sendMessage(id, text, extra) {
        trace.push(['reply', id, text, JSON.parse(JSON.stringify(extra))]);
        return { chat: ctx.chat, message_id: 45 };
      },
    },
    { id: 9, username: 'helper_bot' }
  );
  register(bot, {
    fixEnabled: scenario !== 'disabled',
    addBreadcrumb: () => {},
    isOldMessage: () => scenario === 'old',
    isForwardedOrReply: (target) =>
      target.message.reply_to_message || target.message.forward_date,
    isGroupChat: (target) => target.chat.type === 'supergroup',
    isTopicAuthorized: () => scenario !== 'denied',
    buildAuthErrorMessage: () => 'permission',
    isChatStopped: () => scenario === 'stopped',
    getStoppedChatRejectMessage: () => 'stopped',
    solveOverrides: scenario === 'override' ? ['--attach-logs'] : [],
    resolveLocale: () => 'ru',
    delegation: {
      delegate(command, args, reply) {
        trace.push(['delegate', command, args]);
        if (scenario !== 'delegated') {
          return false;
        }
        return reply('delegated');
      },
    },
    submitWork(target, card, ...args) {
      trace.push([
        'submit',
        target.chat.id,
        target.message.message_thread_id,
        card.message_id,
        ...args,
      ]);
    },
  });
  await bot.middleware()(ctx, async () => {});
  return trace;
}

function verify(trace, scenario) {
  const names = trace.map(([name]) => name);
  if (skip.includes(scenario)) {
    return assert.deepEqual(names, []);
  }
  const denied = refused[scenario];
  const reply = trace.find(([name]) => name === 'reply');
  assert.equal(reply?.[1], scenario === 'private' ? 20 : chatId, scenario);
  if (scenario !== 'disabled') {
    assert.equal(reply[3].reply_to_message_id, 15);
  }
  if (scenario !== 'private') {
    assert.equal(reply[3].message_thread_id, 7, scenario);
  }
  if (denied) {
    assert.deepEqual(names, ['reply']);
    assert.match(reply[2], denied);
    return;
  }
  const args = [
    url,
    scenario === 'unicode' ? '--update-all-dependencies' : '--ci-cd',
    ...(scenario === 'override' ? ['--attach-logs'] : []),
    '--language',
    'ru',
  ];
  assert.deepEqual(trace[0], ['delegate', 'fix', args]);
  if (scenario === 'delegated') {
    assert.deepEqual(names, ['delegate', 'reply']);
    assert.equal(reply[2], 'delegated');
    return;
  }
  assert.deepEqual(names, ['delegate', 'reply', 'submit']);
  assert.match(reply[2], /Requested by: user 20/u);
  assert.deepEqual(trace[2], [
    'submit',
    chatId,
    7,
    45,
    'fix',
    args,
    reply[2],
    scenario === 'override' ? 'docker' : null,
    'codex',
    { owner: 'example', repo: 'project', normalized: url },
  ]);
}

for (const rev of [
  pinned,
  observed,
  '494f274156ac6f9a67fa83983254a85938eeab83',
]) {
  await workspace(async (install, parser) => {
    await install(
      'lib/telegram/messages/telegram-command-text',
      `export * from ${JSON.stringify(parser)};`
    );
    for (const [path, content] of Object.entries(fixtures)) {
      await install(path, content);
    }
    let command;
    for (const [path, first, later] of files) {
      const digest = rev === pinned ? first : later;
      if (digest) {
        const moduleUrl = await install(
          `lib/${path}`,
          await upstream(rev, path, digest)
        );
        if (path === files[0][0]) {
          command = moduleUrl;
        }
      }
    }
    const { registerFixCommand } = await import(command);
    for (const scenario of scenarios) {
      const original = await run(
        registerFixCommand,
        Composer,
        Context,
        scenario
      );
      const migrated = await run(
        registerFixCommand,
        TelegrafComposer,
        TelegrafContext,
        scenario
      );
      assert.deepEqual(migrated, original, scenario);
      verify(migrated, scenario);
    }
    console.log(rev, scenarios.length, 'fix comparisons passed');
  });
}
