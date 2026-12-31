import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCommand } from '../src/cli/execute.js';
import { TlCodec } from '../src/tl.js';
import { Session } from '../src/session.js';

const session = new Session({ authKey: Buffer.alloc(256, 7) });
const agree = ['--write', '--confirm'];
const importArgs = ['auth', 'import', ...agree];
const input = (value) => ({
  async *[Symbol.asyncIterator]() {
    yield Buffer.from(value);
  },
});

async function setup(test) {
  const dir = await mkdtemp(join(tmpdir(), 'anygram-session-'));
  try {
    await chmod(dir, 0o700);
    await writeFile(
      join(dir, 'personal.lino'),
      'anygram\n  account personal\n  role user\n  backend native\n',
      { mode: 0o600 }
    );
    const env = {
      ANYGRAM_HOME: dir,
      ANYGRAM_PERSONAL_API_ID: '1',
      ANYGRAM_PERSONAL_API_HASH: 'fixture',
    };
    const run = (
      args,
      stdin,
      create = () => assert.fail('Unexpected client')
    ) => runCommand([...args, '--account', 'personal'], { env, stdin, create });
    const file = join(dir, 'personal.session');
    const output = join(dir, 'backup');
    const status = async () => (await run(['auth', 'status'])).value.configured;
    await test({ run, dir, file, output, status });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

it('imports a legacy session, exports privately once and removes only local state', () =>
  setup(async ({ run, dir, file, output, status }) => {
    assert.equal(await status(), false);
    const legacy = session.save('gramjs');
    assert.deepEqual((await run(importArgs, input(`${legacy}\n`))).value, {
      saved: true,
    });
    assert.equal(await status(), true);
    const backup = ['auth', 'export', ...agree, '--output', output];
    await run(backup);
    const saved = await readFile(file, 'utf8');
    assert.equal(await readFile(output, 'utf8'), saved);
    assert.equal(new Session(saved).save('gramjs'), legacy);
    if (process.platform !== 'win32') {
      for (const path of [file, output]) {
        assert.equal((await stat(path)).mode & 0o077, 0);
      }
    }
    await assert.rejects(run(importArgs, input(session.save())), {
      code: 'EEXIST',
    });
    await assert.rejects(run(backup), { code: 'EEXIST' });
    await run(['auth', 'logout', ...agree]);
    assert.equal(await status(), false);
    assert.deepEqual((await readdir(dir)).sort(), ['backup', 'personal.lino']);
  }));

it('rejects malformed, empty and keyless session files locally', () =>
  setup(async ({ status, file, run }) => {
    for (const value of [
      'malformed',
      '',
      new Session().save(),
      `${session.save()}!`,
    ]) {
      await writeFile(file, value, { mode: 0o600 });
      await assert.rejects(status(), TypeError);
      await assert.rejects(run(['whoami']), TypeError);
    }
    await assert.rejects(run(['auth', 'export', '--dry-run']), TypeError);
  }));

it('rejects non-files and unsafe POSIX sessions before any export or connection', () =>
  setup(async ({ file, output, run, status }) => {
    await mkdir(file, { mode: 0o700 });
    await assert.rejects(status(), TypeError);
    await rm(file, { recursive: true });
    if (process.platform === 'win32') {
      return;
    }
    await writeFile(file, session.save(), { mode: 0o600 });
    await chmod(file, 0o644);
    await assert.rejects(status(), TypeError);
    await rm(file);
    await writeFile(output, session.save(), { mode: 0o600 });
    await symlink(output, file);
    await assert.rejects(
      run(['auth', 'export', ...agree, '--output', `${file}.bak`]),
      TypeError
    );
    await assert.rejects(run(['whoami']), TypeError);
    await assert.rejects(
      run(['auth', 'login', '--write'], input('')),
      TypeError
    );
  }));

it('rejects corrupt and oversized imports and closes failed readers', () =>
  setup(async ({ run, dir }) => {
    let closed = 0;
    for (const bytes of [
      Buffer.alloc(8193),
      Buffer.concat([Buffer.from(session.save()), Buffer.from([255])]),
      Buffer.from(`${session.save()}!`),
    ]) {
      const stream = {
        async *[Symbol.asyncIterator]() {
          try {
            yield bytes;
          } finally {
            closed++;
          }
        },
      };
      await assert.rejects(run(importArgs, stream), TypeError);
    }
    assert.equal(closed, 3);
    assert.deepEqual(await readdir(dir), ['personal.lino']);
  }));

it('closes login readers after malformed input and after the last requested prompt', () =>
  setup(async ({ run }) => {
    for (const password of [
      '{}',
      '{"password":"private',
      '{"password":"fixture"}',
    ]) {
      let closed = false;
      const stdin = {
        async *[Symbol.asyncIterator]() {
          try {
            yield `${password}\n`;
            yield 'unused';
          } finally {
            closed = true;
          }
        },
      };
      const create = () => ({
        withConnection: (_, { start }) => start.password(),
      });
      const result = run(['auth', 'login', '--write'], stdin, create);
      if (!password.includes('fixture')) {
        await assert.rejects(
          result,
          (error) =>
            error instanceof TypeError && !error.message.includes('private')
        );
      } else {
        assert.equal((await result).value, 'fixture');
      }
      assert.equal(closed, true);
    }
  }));

it('cancels a pending import and releases stdin without publishing a file', () =>
  setup(async ({ dir }) => {
    const controller = new globalThis.AbortController();
    let closed = false;
    const stdin = {
      [Symbol.asyncIterator]() {
        return this;
      },
      next() {
        controller.abort();
        return new Promise(() => {});
      },
      return() {
        closed = true;
        return { done: true };
      },
    };
    await assert.rejects(
      runCommand([...importArgs, '--account', 'personal'], {
        env: { ANYGRAM_HOME: dir },
        signal: controller.signal,
        stdin,
      }),
      { name: 'AbortError' }
    );
    assert.equal(closed, true);
    assert.deepEqual(await readdir(dir), ['personal.lino']);
  }));

it('checks native user identity before saving a login or using a session', () =>
  setup(async ({ dir, file, run, status }) => {
    const codec = new TlCodec();
    const user = codec.decode(
      codec.encode({ _: 'user', id: 9007199254740993n, self: true })
    );
    await writeFile(
      join(dir, 'personal.lino'),
      `anygram\n  account personal\n  role user\n  backend native\n  identity ${user.id}\n`
    );
    const sends = [];
    const create =
      (me) =>
      ({ sessionStore }) => ({
        async withConnection(task, { start }) {
          if (start) {
            await sessionStore.save(session.save());
          }
          return task({
            getMe: async () => me,
            sendMessage: () => sends.push('send'),
          });
        },
      });
    const login = (me) =>
      run(['auth', 'login', '--write'], input(''), create(me));
    const wrong = { ...user, id: user.id - 1n };
    await assert.rejects(login(wrong), { type: 'ACCOUNT_MISMATCH' });
    assert.equal(await status(), false);
    assert.deepEqual((await login(user)).value, user);
    assert.equal(await readFile(file, 'utf8'), session.save());
    const send = (me) =>
      run(
        ['send', '--write', '--chat', '1', '--text', 'test'],
        undefined,
        create(me)
      );
    for (const me of [
      wrong,
      { ...user, bot: true },
      { ...user, self: false },
      { ...user, deleted: true },
      { ...user, _: 'userEmpty' },
      { ...user, id: Number(user.id) },
      null,
    ]) {
      await assert.rejects(send(me), { type: 'ACCOUNT_MISMATCH' });
    }
    await send(user);
    assert.deepEqual(sends, ['send']);
  }));

it('keeps journal and limits inspection offline with a configured session', () =>
  setup(async ({ run }) => {
    await run(importArgs, input(session.save()));
    const local = { health: () => ({ local: true }) };
    for (const command of ['limits', 'journal']) {
      const result = await run([command], undefined, () => ({
        pacing: local,
        recovery: local,
      }));
      assert.deepEqual(result.value, { local: true });
    }
  }));
