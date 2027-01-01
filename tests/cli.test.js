import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decode, encodeCompact } from 'lino-objects-codec';
import { unpack } from '../src/journal.js';
import { runCommand, render } from '../src/cli/execute.js';
import { profileTree } from '../src/cli/options.js';

const tree = 'anygram\n  account work-bot\n  backend native\n  format lino\n';
it('parses reference trees and rejects malformed or ambiguous profiles', () => {
  assert.deepEqual(profileTree(tree), {
    account: 'work-bot',
    backend: 'native',
    format: 'lino',
  });
  for (const input of [
    '{}',
    `${tree}  account other`,
    `${tree}  backend: other`,
    `${tree}  token secret`,
    `${tree}  role bot\n  identity 4503599627370496`,
    `${tree}  identity 0`,
    `${tree}  identity -1`,
  ]) {
    assert.throws(() => profileTree(input));
  }
});
it('preserves graph identity and Telegram scalar types', () => {
  const shared = { name: '🙂' };
  shared.self = shared;
  const result = decode({
    notation: encodeCompact({ obj: { a: shared, b: shared } }),
  });
  assert.equal(result.a, result.b);
  assert.equal(result.a.self, result.a);
  const value = {
    id: 9007199254740993n,
    chat: -1001234567890n,
    bytes: Buffer.from([0, 255]),
    flag: false,
    items: ['bytes', '🙂'],
  };
  for (const format of ['json', 'lino']) {
    const output = render({ format, value });
    assert.deepEqual(
      unpack(
        format === 'json' ? JSON.parse(output) : decode({ notation: output })
      ),
      value
    );
  }
});
it('checks role, write intent and account before constructing a client', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'anygram-cli-'));
  const profile = join(dir, 'work-bot.lino');
  try {
    await chmod(dir, 0o700);
    await writeFile(profile, `${tree}  role bot\n`, { mode: 0o600 });
    const env = { ANYGRAM_HOME: dir };
    const calls = [];
    const run = (...args) =>
      runCommand([...args, '--account', 'work-bot'], {
        env,
        create: () => ({
          sendMessage(...args) {
            calls.push(args);
            return {
              chat: { id: Number(args[0]) },
              text: args[1],
              message_id: 1,
            };
          },
        }),
      });
    const send = ['send', '--chat', '-1001234567890', '--text', '🙂'];
    for (const args of [
      send,
      [...send, '--write'],
      [...send, '--write', '--dry-run'],
      ['history', '--chat', '@example'],
      ['whoami', '--backend', 'web'],
      ['delete', '--write', '--message', '1', '--chat', '1'],
      ['whoami', '--token', 'bad'],
    ]) {
      await assert.rejects(run(...args));
    }
    assert.equal((await run(...send, '--dry-run')).value.dryRun, true);
    assert.deepEqual(calls, []);
    env.ANYGRAM_WORK_BOT_TOKEN = 'fixture';
    await run(...send, '--write');
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].slice(0, 2), ['-1001234567890', '🙂']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it('checks bot identity before reporting whoami', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'anygram-bot-'));
  try {
    await chmod(dir, 0o700);
    await writeFile(join(dir, 'work-bot.lino'), `${tree}  role bot\n`, {
      mode: 0o600,
    });
    const wire = JSON.parse(await readFile('contracts/bot-wire.json', 'utf8'));
    const run = (me) =>
      runCommand(['whoami', '--account', 'work-bot'], {
        env: { ANYGRAM_HOME: dir, ANYGRAM_WORK_BOT_TOKEN: '1:fixture' },
        create: () => ({ getMe: async () => me }),
      });
    assert.deepEqual((await run(wire[3].result)).value, wire[3].result);
    for (const me of [
      ...wire.slice(5).map((row) => row.result),
      null,
      { id: 1 },
      { id: true, is_bot: true },
    ]) {
      await assert.rejects(run(me), /Invalid bot identity/);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('requires an explicit matching Web route, intent and signed user profile', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'anygram-web-'));
  try {
    await chmod(dir, 0o700);
    await writeFile(
      join(dir, 'alice.lino'),
      'anygram\n  account alice\n  role user\n  backend web-k\n  identity 123\n',
      { mode: 0o600 }
    );
    const calls = [];
    const command = (name, ...args) =>
      runCommand(
        [
          name,
          '--account',
          'alice',
          '--chat',
          '-100',
          ...(['draft', 'dialogs', 'archive', 'unarchive', 'search'].includes(
            name
          )
            ? []
            : ['--message', '7']),
          ...webText(name),
          ...args,
        ],
        {
          env: { ANYGRAM_HOME: dir, ANYGRAM_ALICE_WEB_HELPER: '/trusted' },
          create: () => assert.fail('wrong route'),
          helper: (path, request) => calls.push([path, request]),
        }
      );
    const run = (...args) => command('edit', ...args);
    await assert.rejects(run('--write', '--key', 'change'));
    await assert.rejects(
      run('--write', '--key', 'change', '--backend', 'web-a')
    );
    await assert.rejects(run('--write', '--backend', 'web-k'));
    await run('--dry-run', '--backend', 'web-k', '--key', 'change');
    assert.equal(calls.length, 0);
    await run(
      '--write',
      '--key',
      'change',
      '--backend',
      'web-k',
      '--topic',
      '5'
    );
    assert.deepEqual(calls, [
      [
        '/trusted',
        {
          client: 'k',
          operation: 'edit',
          peer: '-100',
          text: 'test',
          write: true,
          message: '7',
          topic: '5',
          key: 'change',
          account: '123',
        },
      ],
    ]);
    await command(
      'reply',
      '--write',
      '--key',
      'respond',
      '--backend',
      'web-k',
      '--topic',
      '5'
    );
    assert.deepEqual(calls[1][1], {
      ...calls[0][1],
      operation: 'reply',
      key: 'respond',
    });
    const searchArgs = ['--backend', 'web-k', '--key', 'lookup'];
    await verifyThread(command, calls, searchArgs);
    await command('search', ...searchArgs);
    assert.deepEqual(calls.at(-1)[1], {
      operation: 'search',
      key: 'lookup',
      account: '123',
      peer: '-100',
      topic: undefined,
      client: 'k',
      text: 'test',
    });
    await assert.rejects(command('search', ...searchArgs, '--write'));
    await assert.rejects(command('search', ...searchArgs, '--message', '7'));
    for (const operation of ['reaction', 'unreact']) {
      const args = ['--backend', 'web-k', '--key', operation];
      await assert.rejects(command(operation, ...args));
      await command(operation, ...args, '--write');
      assert.equal(calls.at(-1)[1].operation, operation);
    }
    await checkDialog(command, calls, searchArgs);
    for (const operation of ['archive', 'unarchive']) {
      const args = ['--write', '--backend', 'web-k', '--key', operation];
      await assert.rejects(command(operation, ...args));
      for (const flag of ['--message', '--topic', '--text']) {
        await assert.rejects(
          command(operation, ...args, '--confirm', flag, '7')
        );
      }
      await command(operation, ...args, '--confirm');
      assert.deepEqual(calls.at(-1)[1], {
        operation,
        key: operation,
        client: 'k',
        account: '123',
        peer: '-100',
        write: true,
        topic: undefined,
      });
    }
    for (const operation of ['pin', 'unpin']) {
      const args = ['--write', '--backend', 'web-k', '--key', operation];
      await assert.rejects(command(operation, ...args));
      await assert.rejects(
        command(operation, ...args, '--confirm', '--text', 'ignored')
      );
      await command(operation, ...args, '--confirm');
      assert.deepEqual(calls.at(-1)[1], {
        operation,
        key: operation,
        client: 'k',
        account: '123',
        peer: '-100',
        message: '7',
        write: true,
        topic: undefined,
      });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('resolves explicit profile definitions and rejects unresolved identities', async () => {
  const inputFile = await readFile('contracts/profile.lino', 'utf8');
  for (const eol of ['\n', '\r\n']) {
    const profile = inputFile.replace(/\r?\n/g, eol);
    assert.deepEqual(profileTree(profile), {
      ...profileTree(tree),
      role: 'bot',
    });
    for (const input of [
      profile.replace(`@route: native${eol}`, ''),
      `@route: web-k${eol}${profile}`,
      `@extra: unused${eol}${profile}`,
      profile.replace('@route: native', '@route: @route'),
      profile.replace('backend @route', 'backend: @route'),
    ]) {
      assert.notEqual(input, profile);
      assert.throws(() => profileTree(input));
    }
  }
});

it('reads login input split inside a UTF-8 sequence without echoing it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'anygram-login-'));
  try {
    await chmod(dir, 0o700);
    await writeFile(
      join(dir, 'alice.lino'),
      'anygram\n  account alice\n  role user\n  backend native\n',
      { mode: 0o600 }
    );
    const stdin = {
      async *[Symbol.asyncIterator]() {
        for (const byte of Buffer.from('{"password":"🙂"}\n')) {
          yield Buffer.from([byte]);
        }
      },
    };
    const env = {
      ANYGRAM_HOME: dir,
      ANYGRAM_ALICE_API_ID: '1',
      ANYGRAM_ALICE_API_HASH: 'fixture',
    };
    const me = { _: 'user', id: 1n, self: true, bot: false, deleted: false };
    const create = () => ({
      async withConnection(task, { start }) {
        assert.equal(await start.password(), '🙂');
        return task({ getMe: () => me });
      },
    });
    const result = await runCommand(
      ['auth', 'login', '--account', 'alice', '--write'],
      { env, stdin, create }
    );
    assert.deepEqual(result.value, me);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('rejects invalid browser targets and missing consent before starting a helper', async () => {
  const { runHelper } = await import('../src/cli/web.js');
  const signal = new globalThis.AbortController().signal;
  const req = {
    key: 'ok',
    account: '1',
    peer: '-100',
    client: 'k',
    operation: 'edit',
    message: '7',
    text: '🙂',
    write: true,
  };
  for (const patch of [
    { write: false },
    { peer: '-9223372036854775809' },
    { message: '2147483648' },
    { account: '01' },
    { topic: '-1' },
    { topic: '2147483648' },
    { text: '🙂'.repeat(2049) },
    { key: '🙂'.repeat(65) },
    { operation: 'delete' },
  ]) {
    await assert.rejects(
      async () =>
        runHelper(
          join(tmpdir(), 'missing', 'helper'),
          { ...req, ...patch },
          signal
        ),
      TypeError
    );
  }
});

it('binds a native bot profile to the selected identity before writing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'anygram-selected-'));
  try {
    await chmod(dir, 0o700);
    await writeFile(
      join(dir, 'work-bot.lino'),
      `${tree}  role bot\n  identity 2\n`,
      { mode: 0o600 }
    );
    const calls = [];
    const run = (id, args) =>
      runCommand([...args, '--account', 'work-bot'], {
        env: { ANYGRAM_HOME: dir, ANYGRAM_WORK_BOT_TOKEN: '2:fixture' },
        create: () => ({
          getMe() {
            calls.push('getMe');
            return { is_bot: true, id };
          },
          sendMessage() {
            calls.push('send');
            return { chat: { id: 1 }, text: 'hello', message_id: 1 };
          },
        }),
      });
    const send = ['send', '--chat', '1', '--text', 'hello', '--write'];
    await assert.rejects(run(3, send), { type: 'ACCOUNT_MISMATCH' });
    await assert.rejects(run(3, ['whoami']), { type: 'ACCOUNT_MISMATCH' });
    await run(2, send);
    assert.equal((await run(2, ['whoami'])).value.id, 2);
    assert.deepEqual(calls, ['getMe', 'getMe', 'getMe', 'send', 'getMe']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

async function verifyThread(command, calls, searchArgs) {
  await assert.rejects(command('schedule', ...searchArgs, '--write'));
  await assert.rejects(command('schedule', ...searchArgs, '--text', 'never'));
  await command('schedule', ...searchArgs);
  assert.deepEqual(calls.at(-1)[1], {
    operation: 'schedule',
    key: 'lookup',
    topic: undefined,
    message: '7',
    peer: '-100',
    client: 'k',
    account: '123',
  });
  await assert.rejects(command('thread', ...searchArgs));
  await assert.rejects(command('thread', ...searchArgs, '--topic', '7'));
  await assert.rejects(
    command('thread', ...searchArgs, '--topic', '5', '--write')
  );
  await command('thread', ...searchArgs, '--topic', '5');
  assert.deepEqual(calls.at(-1)[1], {
    operation: 'thread',
    key: 'lookup',
    topic: '5',
    message: '7',
    peer: '-100',
    client: 'k',
    account: '123',
  });
}

async function checkDialog(command, calls, searchArgs) {
  await assert.rejects(command('draft', ...searchArgs));
  for (const flag of ['--topic', '--message']) {
    await assert.rejects(command('draft', ...searchArgs, '--write', flag, '7'));
  }
  await command('draft', ...searchArgs, '--write');
  assert.deepEqual(calls.at(-1)[1], {
    account: '123',
    client: 'k',
    key: 'lookup',
    peer: '-100',
    operation: 'draft',
    topic: undefined,
    write: true,
    text: 'test',
  });
  await command('dialogs', ...searchArgs);
  assert.deepEqual(calls.at(-1)[1], {
    account: '123',
    client: 'k',
    key: 'lookup',
    peer: '-100',
    operation: 'dialogs',
    topic: undefined,
  });
  for (const invalid of [
    ['--stream'],
    ['--limit', '1'],
    ['--write'],
    ['--topic', '1'],
    ['--message', '7'],
  ]) {
    await assert.rejects(command('dialogs', ...searchArgs, ...invalid));
  }
}

function webText(name) {
  return [
    'dialogs',
    'archive',
    'unarchive',
    'pin',
    'unpin',
    'schedule',
    'thread',
  ].includes(name)
    ? []
    : ['--text', ['reaction', 'unreact'].includes(name) ? '🙂' : 'test'];
}
