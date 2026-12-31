// Execute only the hash-checked Telegram commands. Keep login, VK, cache and
// network access outside this fixture, including during original CLI startup.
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
import yargs from 'yargs/yargs';
import { hideBin } from 'yargs/helpers';
import { Api } from 'telegram/tl/index.js';
import { followSource } from './load-follow-scenario.mjs';
import {
  harness,
  response,
  channel,
  updates,
} from '../tests/fixtures/follow-cli.js';
import { FollowClient } from '../examples/follow-client.js';

const execute = promisify(execFile);
const files = [
  'telegram-follow.mjs',
  'telegram-join-group.mjs',
  'telegram.lib.mjs',
  'lino.lib.mjs',
];
const sources = files.map(followSource);
const librarySource = sources[2];
const original = new Function(
  'Api',
  `'use strict';\n${librarySource.slice(librarySource.indexOf('export class ') + 7, librarySource.indexOf('export default '))}\nreturn TelegramUserClient`
)(Api);
const { lino } =
  await import('../docs/case-studies/issue-1/data/follow-source/lino.lib.mjs');
lino.requireFile = () => assert.fail('Unexpected cache read');

async function legacy(args, batch, timeout = false) {
  const state = harness();
  const output = [];
  const log = (...pieces) => output.push(pieces.join(' '));
  const user = Object.create(original.prototype);
  let closed = 0;
  Object.assign(user, {
    Api,
    connect() {
      if (timeout) {
        throw new Error('TIMEOUT');
      }
      user.client = state.client.gramjs;
    },
    disconnect() {
      closed++;
      user.client = null;
    },
  });
  const proc = {
    argv: ['node', files[batch ? 0 : 1], ...args],
    exitCode: 0,
    exit(code) {
      this.exitCode = code;
    },
  };
  const source = sources[batch ? 0 : 1];
  const start = source.indexOf('class Telegram');
  const end = source.indexOf('yargs(hideBin(');
  assert.ok(start > 0 && end > start && source.trimEnd().endsWith('.argv;'));
  const launch = new Function(
    'TelegramUserClient',
    'console',
    'process',
    'yargs',
    'hideBin',
    'lino',
    'CACHE_FILES',
    'setTimeout',
    `'use strict';\n${source.slice(start, end).replace(/const argv =\s*$/, '')}\nreturn ${source.slice(end).trimEnd().slice(0, -6)}.parseAsync();`
  );
  let pauses = 0;
  await launch(
    class {
      constructor() {
        return user;
      }
    },
    { log, error: log },
    proc,
    (argv) => yargs(argv).exitProcess(false),
    hideBin,
    lino,
    {},
    (fn) => {
      assert.ok(++pauses < 40);
      fn();
    }
  );
  assert.equal(closed, 1);
  return {
    output,
    code: proc.exitCode,
    calls: state.calls.map((call) => call._),
  };
}
const jsonOf = ({ output }) => JSON.parse(output.at(-1));
async function compare(run) {
  const batch = [
    '(telegramLinks: t.me/existing t.me/fresh)',
    '-j',
    '-v',
    '-d',
    '0',
    '-s',
    '--debug',
  ];
  const before = await legacy(batch, true);
  const state = harness();
  const updated = await run(batch, state.io);
  assert.equal(updated.exitCode, 0);
  assert.deepEqual(jsonOf(state), jsonOf(before));
  assert.deepEqual(jsonOf(state).joined, ['t.me/fresh']);
  assert.deepEqual(jsonOf(state).alreadyMember, ['t.me/existing']);
  assert.equal(
    before.calls.filter((op) => op === 'channels.joinChannel').length,
    1
  );
  assert.deepEqual(
    state.calls.map((r) => r._),
    ['messages.getDialogs', 'contacts.resolveUsername', 'channels.joinChannel']
  );
  const listing = await legacy(['list', '-j'], false);
  const listed = harness();
  await run(['list', '-j'], listed.io);
  assert.deepEqual(
    jsonOf(listed).map(({ markedId, ...item }) => {
      assert.equal(markedId, '-1007');
      return item;
    }),
    jsonOf(listing)
  );
  for (const op of ['join', 'leave']) {
    const args = [op, 'https://t.me/fresh'];
    const old = await legacy(args, false);
    const migrated = harness();
    assert.equal((await run(args, migrated.io)).exitCode, 0);
    const method = `channels.${op}Channel`;
    assert.equal(old.calls.filter((name) => name === method).length, 1);
    assert.equal(migrated.calls.filter((r) => r._ === method).length, 1);
  }
  const timeout = await legacy(batch, true, true);
  assert.equal(timeout.code, 0);
  assert.deepEqual(timeout.calls, []);
  assert.ok(
    timeout.output.some((line) => line.includes('Processing completed'))
  );
  await assert.rejects(
    run(batch, {
      createAccount() {
        throw new Error('TIMEOUT');
      },
    }),
    /TIMEOUT/
  );
  const details = ['join', 'https://t.me/fresh', '-i', '-m'];
  const missing = await legacy(details, false);
  assert.ok(
    missing.output.some((line) =>
      line.includes('showGroupInfo is not a function')
    )
  );
  const fixed = harness();
  await run([...details, '-j'], fixed.io);
  assert.equal(jsonOf(fixed).info.id, '8');
  assert.equal(jsonOf(fixed).messages[0].message, 'Recent history');
}
async function corrected(run) {
  const old = Object.create(original.prototype);
  assert.equal(old.parseInviteLink('t.me/joinchatters').type, 'private');
  const sameId = [
    { entity: { _: 'user', id: 7n } },
    { entity: channel(7n, 'existing') },
  ];
  assert.equal(
    await old.getDialogByEntity(sameId[1].entity, sameId),
    sameId[0]
  );
  const state = harness();
  const bridge = new FollowClient(state.client);
  await bridge.withConnection(async () => {
    assert.equal(bridge.parseInviteLink('t.me/joinchatters').type, 'public');
    assert.equal(
      await bridge.getDialogByEntity(sameId[1].entity, sameId),
      sameId[1]
    );
  });
  const settings = harness((request) => {
    if (request._ === 'account.getNotifySettings') {
      return { _: 'peerNotifySettings', mute_until: 0 };
    }
    if (request._ === 'account.updateNotifySettings') {
      return true;
    }
    if (request._ === 'folders.editPeerFolders') {
      return {
        ...updates(),
        updates: [
          {
            _: 'updateFolderPeers',
            folder_peers: [
              {
                _: 'folderPeer',
                peer: { _: 'peerChannel', channel_id: 7n },
                folder_id: 1,
              },
            ],
          },
        ],
      };
    }
    if (request._ === 'messages.checkChatInvite') {
      if (request.hash === 'Expired') {
        throw new Error('INVITE_HASH_EXPIRED');
      }
      return { _: 'chatInvite', title: 'Private' };
    }
    if (request._ === 'messages.importChatInvite') {
      throw new Error('INVITE_REQUEST_SENT');
    }
    return response(request);
  });
  const result = await run(
    [
      '(t.me/existing t.me/+Expired t.me/+Pending)',
      '-d',
      '0',
      '-m',
      '-a',
      '-j',
    ],
    settings.io
  );
  assert.equal(result.exitCode, 1);
  assert.deepEqual(jsonOf(settings), {
    joined: [],
    alreadyMember: ['t.me/existing'],
    requestSent: ['t.me/+Pending'],
    failed: [{ link: 't.me/+Expired', error: 'Invite link expired' }],
    invalid: [],
    muted: ['t.me/existing'],
    archived: ['t.me/existing'],
    alreadyMuted: [],
    alreadyArchived: [],
  });
  assert.equal(
    settings.calls.filter((r) => r._ === 'messages.importChatInvite').length,
    1
  );
}
const cwd = await mkdtemp(join(tmpdir(), 'anygram-follow-'));
try {
  const patch = resolve('docs/case-studies/issue-17/follow.patch');
  for (const [i, file] of files.entries()) {
    await writeFile(join(cwd, file), sources[i]);
  }
  await execute('git', ['apply', patch], { cwd });
  await symlink(resolve('.'), join(cwd, 'anygram'), 'junction');
  const entry = join(cwd, 'anygram-follow.mjs');
  const { run } = await import(pathToFileURL(entry).href);
  await compare(run);
  await corrected(run);
  const help = await execute(process.execPath, [entry, '--help'], {
    cwd,
    env: {},
  });
  assert.match(help.stdout, /Follow links/);
  assert.equal(help.stderr, '');
  await execute('git', ['apply', '--reverse', patch], { cwd });
  await rm(join(cwd, 'anygram'));
  assert.deepEqual((await readdir(cwd)).sort(), [...files].sort());
  for (const [i, file] of files.entries()) {
    assert.equal(await readFile(join(cwd, file), 'utf8'), sources[i]);
  }
  console.log('Follow commands and JSON compared, rollback verified.');
} finally {
  await rm(cwd, { recursive: true, force: true });
}
