// Original registrations with inert session, invitation and transport dependencies.
import assert from 'node:assert/strict';
import { Composer, Context } from 'telegraf';
import { TelegrafComposer, TelegrafContext } from '../src/index.js';
import { pinned, observed, upstream, workspace } from './hive-source.mjs';

const hashes = {
  [pinned]: [
    'c56b2dc0834b4ff28e4c964082f305766f55a102a5606f2ad68ceebb7015fad7',
    'c66f525b7f5d4e61dfde9395cad1832b26c6dca69206171cc0dd85da9d436a39',
  ],
  [observed]: [
    '3459ef89d233a2e3c266e3feeba5df250ecc5c492ad264ec27736754a4c9354e',
    '27471ad0c8997552191fce4dac1c953500432c7e3cefb449074e16f6504e1dbb',
  ],
};

const stubs = {
  'i18n/i18n':
    'export const resolveLocaleFromTelegramCtx = () => "en", t = key => key;',
  'sessions/task-target': 'export const matchesTaskLink = () => false;',
  'sessions/task-operation':
    'export const taskOperation = () => "solve", taskKey = url => url;',
  'sessions/monitor/index': '',
  'telegram/messages/telegram-markdown':
    'export const escapeMarkdown = String;',
  'telegram/messages/telegram-safe-reply':
    'export const safeReply = (ctx, text, options) => ctx.reply(text, options);',
  'telegram/commands/telegram-start-stop-command': `
    export const extractStopTarget = text => ({ value: text.split(" ")[1] });
    export const isStopTargetRequester = ({userId, sessionInfo}) => userId === sessionInfo.requester;
  `,
  'telegram/progress': `
    export const beginProgress = (ctx, text, options) => ctx.reply(text, options);
    export const beginTaskProgress = beginProgress;
    export const updateProgress = (ctx, card, ...args) => ctx.telegram.editMessageText(ctx.chat.id, card.message_id, undefined, ...args);
  `,
  'runtime/errors/diagnosis':
    'export const diagnoseFailure = () => ({publicMessage: "unavailable", message: "unavailable"});',
  'github/auth/invitations': `
    export const listInvitations = (kind, run) => run(kind);
    export const acceptInvitation = (kind, item, run) => run(kind, item);
  `,
  'github/issues/issue-link-verification': `
    export const runLinkGh = () => { throw new Error("Missing fixture"); };
    export const ghPaginated = (run, path) => run(path.endsWith("invitations") ? "repository" : "organization");
  `,
  'github/rate-limit':
    'export const ghWithRateLimitRetry = run => run(), isReadOnlyGhCommand = () => false;',
  'config/config': 'export const githubLimits = {};',
  // Never invoke the legacy handler's exec callback.
  'git-hosting/routing': `
    let record;
    export function capture(fn) { record = fn; }
    export const runShell = (_, command) => record(command);
  `,
};
const controls = [
  ['pause', 'ok', 'paused'],
  ['unpause', 'ok', 'unpaused'],
  ['resume', 'ok', 'resumed'],
  ['resume', 'private', 'resumed'],
  ['resume', 'missing', 'missing'],
  ['resume', 'claimed', 'conflict'],
  ['resume', 'active', 'conflict'],
  ['resume', 'queued', 'conflict'],
  ['resume', 'paused', 'stopped'],
  ['resume', 'other-chat', 'unauthorized'],
  ['resume', 'denied', 'unauthorized'],
  ['resume', 'creator', 'resumed'],
  ['resume', 'partial', 'owner'],
  ['resume', 'disconnected', 'owner'],
  ['resume', 'failed', 'failed'],
  ['resume', 'elsewhere'],
  ['resume', 'forwarded'],
  ['resume', 'old'],
  ['list', 'ok', 'task_control_list'],
  ['status', 'ok', 'task_state_running'],
];
const invitations = [
  ['accept_invites', 'ok', 'Successfully accepted 2'],
  ['acceptinvites', 'empty', 'No pending invitations'],
  ['accept_invites', 'failed', '1 error'],
  ['accept_invites', 'denied', 'not authorized'],
  ['accept_invites', 'private', 'group chats'],
  ['accept_invites', 'forwarded'],
  ['accept_invites', 'elsewhere'],
  ['accept_invites', 'old'],
];

function fixture(scenario, trace) {
  const sessionInfo = {
    isolationBackend: 'docker',
    requester: ['creator', 'partial', 'disconnected', 'mismatch'].includes(
      scenario
    )
      ? 3
      : 20,
    chatId: scenario === 'other-chat' ? -95 : -90,
    url: 'https://github.com/example/project/issues/1',
  };
  const entry = { sessionName: 'job', sessionInfo };
  const operation = (name) => (id, params) => {
    trace.push(['operation', name, id, params]);
    return {
      success: scenario !== 'failed',
      state: 'running',
      sessionId: id,
      error: 'unavailable',
    };
  };
  return {
    isOldMessage: () => scenario === 'old',
    isForwarded: () => scenario === 'forwarded',
    isForwardedOrReply: () => scenario === 'forwarded',
    isGroupChat: (ctx) => ctx.chat.type === 'supergroup',
    isChatAuthorized: () => false,
    isTopicAuthorized: (ctx) =>
      scenario !== 'denied' && ctx.message.message_thread_id === 7,
    addBreadcrumb() {},
    claimUrl(url, kind) {
      trace.push(['claim', url, kind]);
      return scenario === 'claimed' ? undefined : () => trace.push(['release']);
    },
    getSolveQueue: () => ({
      findLaunchConflict: () =>
        scenario === 'queued' ? { sessionName: 'other' } : undefined,
    }),
    isIntakePaused: () => scenario === 'paused',
    getStoppedChatRejectMessage: () => 'stopped',
    monitor: {
      getActiveSessions: () => [entry],
      findTrackedSessionByIdentifier: (name) =>
        name === 'job' && scenario !== 'missing' ? entry : undefined,
      hasActiveSessionForUrlAsync: () =>
        Promise.resolve({
          isActive: scenario === 'active',
        }),
      pauseTrackedSession: operation('pause'),
      unpauseTrackedSession: operation('unpause'),
      resumeStoppedSession: operation('resume'),
      getDockerTaskControlState: operation('status'),
    },
    runGh(kind, item) {
      if (item) {
        trace.push(['accept', kind]);
        if (scenario === 'failed' && kind === 'organization') {
          throw new Error('unavailable');
        }
        return;
      }
      trace.push(['list', kind]);
      if (scenario === 'empty') {
        return [];
      }
      return kind === 'repository'
        ? [{ id: 5, repository: { full_name: 'test/project' } }]
        : [{ state: 'pending', organization: { login: 'test-org' } }];
    },
  };
}

function transport(trace, scenario) {
  return {
    webhookReply: false,
    callApi() {
      throw new Error('Unexpected transport call');
    },
    getChatMember(chat, id) {
      trace.push(['member', chat, id]);
      if (scenario === 'disconnected') {
        return Promise.reject(new Error('TLS'));
      }
      return Promise.resolve(
        scenario === 'partial'
          ? {}
          : {
              status: 'creator',
              user: { id: scenario === 'mismatch' ? 25 : id },
            }
      );
    },
    sendMessage(chat, text, extra) {
      trace.push(['reply', chat, text, extra]);
      return { message_id: 71 };
    },
    editMessageText(chat, id, inline, text, extra, options) {
      trace.push(['edit', chat, text, { id, inline, ...extra, ...options }]);
      return true;
    },
  };
}
function check(trace, command, scenario, expected) {
  const replies = trace.filter(([kind]) => kind === 'reply');
  const edits = trace.filter(([kind]) => kind === 'edit');
  const operations = trace.filter(([kind]) => kind === 'operation');
  assert.equal(replies.length, Number(!!expected));
  if (!expected) {
    assert.deepEqual(trace, []);
    return;
  }
  assert.equal(replies[0][1], scenario === 'private' ? 20 : -90);
  assert.equal(replies[0][3].reply_to_message_id, 15);
  assert.equal(
    replies[0][3].message_thread_id,
    scenario === 'private' ? undefined : 7
  );
  assert.ok(
    (edits.at(-1) ?? replies[0])[2].includes(expected),
    JSON.stringify(trace)
  );
  if (command.startsWith('accept')) {
    const count = { ok: 2, failed: 2, empty: 0 }[scenario] ?? 0;
    assert.equal(edits.length, count ? 4 : Number(scenario === 'empty'));
    assert.equal(trace.filter(([kind]) => kind === 'accept').length, count);
    for (const edit of edits) {
      assert.equal(edit[1], -90);
      assert.equal(edit[3].id, 71);
      assert.equal(edit[3].parse_mode, 'MarkdownV2');
    }
    return;
  }
  assert.equal(
    operations.length,
    Number(
      ['ok', 'private', 'creator', 'failed'].includes(scenario) ||
        expected === 'resumed'
    )
  );
  if (command === 'pause') {
    assert.equal(operations[0][3].reason, '—update 🙂');
  }
  const claimed = trace.some(([kind]) => kind === 'claim');
  assert.equal(
    trace.filter(([kind]) => kind === 'release').length,
    Number(claimed && scenario !== 'claimed')
  );
}

async function run(Bot, Ctx, register, capture, [command, scenario, expected]) {
  const bot = new Bot();
  const trace = [];
  const options = fixture(scenario, trace);
  capture((cmd) => {
    assert.ok(
      [
        'gh api -X PATCH /user/repository_invitations/5',
        'gh api -X PATCH /user/memberships/orgs/test-org -f state=active',
      ].includes(cmd)
    );
    return options.runGh(
      cmd.endsWith('/5') ? 'repository' : 'organization',
      true
    );
  });
  register(bot, options);
  const word = `/${command}${scenario === 'elsewhere' ? '@other' : '@HelperBot'}`;
  const args = command === 'pause' ? ' job --reason —update 🙂' : ' job';
  const message = {
    ...(scenario === 'private'
      ? { chat: { id: 20, type: 'private' } }
      : {
          chat: { id: -90, type: 'supergroup' },
          message_thread_id: 7,
          is_topic_message: true,
        }),
    message_id: 15,
    date: 1,
    from: { id: 20, username: 'owner' },
    text:
      word + (command.startsWith('accept') || command === 'list' ? '' : args),
    entities: [{ type: 'bot_command', offset: 0, length: word.length }],
  };
  const ctx = new Ctx({ update_id: 1, message }, transport(trace, scenario), {
    id: 9,
    username: 'HelperBot',
  });
  await bot.middleware()(ctx, async () => {});
  check(trace, command, scenario, expected);
  return trace;
}

await workspace(async (install) => {
  let capture;
  for (const [path, content] of Object.entries(stubs)) {
    const url = await install(path, content);
    if (path === 'git-hosting/routing') {
      ({ capture } = await import(url));
    }
  }
  for (const [rev, [control, invite]] of Object.entries(hashes)) {
    for (const [path, digest, name, cases] of [
      [
        'telegram/commands/telegram-pause-resume-command',
        control,
        'registerPauseResumeCommands',
        [
          ...controls,
          ['resume', 'mismatch', rev === pinned ? 'resumed' : 'owner'],
        ],
      ],
      [
        'github/auth/telegram-accept-invitations',
        invite,
        'registerAcceptInvitesCommand',
        invitations,
      ],
    ]) {
      const source = await upstream(rev, path, digest);
      const handler = await import(await install(`${path}-${rev}`, source));
      for (const scenario of cases) {
        const original = await run(
          Composer,
          Context,
          handler[name],
          capture,
          scenario
        );
        const migrated = await run(
          TelegrafComposer,
          TelegrafContext,
          handler[name],
          capture,
          scenario
        );
        assert.deepEqual(migrated, original);
      }
      console.log(rev, name, cases.length);
    }
  }
});
