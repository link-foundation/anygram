import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { Anygram, Api, createAdapter, Session } from '../src/index.js';
import { withTelegramAccount } from '../examples/telegram-session.mjs';
import { isolatedJournal } from './fixtures/durability.js';

const account = '9007199254740993';
const user = { _: 'user', id: BigInt(account), self: true };
const session = new Session({ authKey: Buffer.alloc(256, 7) });
const legacy = `${session.save('gramjs')}\n`;
async function setup(test) {
  const root = await mkdtemp(join(tmpdir(), 'anygram-owner-'));
  const path = join(root, '.telegram_session');
  const events = [];
  const config = {
    apiId: 7,
    apiHash: 'fixture',
    path,
    account,
    backend: 'native',
    style: 'gramjs',
    store: isolatedJournal().store,
  };
  const respond = { me: user };
  config.create = (options) => {
    events.push('create');
    const backend = config.backend;
    assert.equal(options.backend, backend);
    assert.equal(options.native, backend === 'native');
    assert.deepEqual(options.libraries, backend === 'native' ? [] : [backend]);
    assert.equal(options.durability.account, `user/${account}`);
    assert.equal(options.durability.store, config.store);
    assert.equal(`${new Session(options.session).save('gramjs')}\n`, legacy);
    for (const field of ['sessionStore', 'onSession', 'token']) {
      assert.equal(field in options, false);
    }
    const adapter = createAdapter(
      backend,
      {
        connect() {
          events.push('connect');
        },
        start() {
          assert.fail('Unexpected login');
        },
        disconnect() {
          events.push('disconnect');
        },
        call(method) {
          events.push(method);
          assert.equal(method, 'users.getUsers');
          if (respond.me instanceof Error) {
            throw respond.me;
          }
          return [respond.me];
        },
      },
      { kind: 'mtproto' }
    );
    return new Anygram({ ...options, adapters: [adapter] });
  };
  try {
    await writeFile(path, legacy, { mode: 0o600 });
    await test({ config, events, respond, path });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
const expected = ['create', 'connect', 'users.getUsers', 'disconnect'];
for (const style of ['gramjs', 'teleproto']) {
  it(`${style} restores a private user slot without prompting or rewriting the session`, () =>
    setup(async ({ config, events, path }) => {
      config.style = style;
      for (const backend of ['native', 'gramjs', 'teleproto']) {
        config.backend = backend;
        const value = await withTelegramAccount(config, async (ctx) => {
          assert.equal(ctx.Api, Api);
          assert.equal(ctx.client, ctx.scoped[style]);
          assert.equal(ctx.scoped.selected, backend);
          assert.equal(ctx.account, account);
          assert.deepEqual(events, expected.slice(0, 3));
          return 'done';
        });
        assert.equal(value, 'done');
        assert.deepEqual(events.splice(0), expected);
        assert.equal(await readFile(path, 'utf8'), legacy);
      }
    }));
}
it('disconnects on timeout, unknown identity, wrong role or failure after selection', () =>
  setup(async ({ config, events, respond, path }) => {
    let ran = 0;
    const run = () => {
      ran++;
      throw new Error('handler failure');
    };
    for (const me of [
      { ...user, id: 42n },
      { ...user, self: false },
      { ...user, bot: true },
      { ...user, id: Number(account) },
      { ...user, _: 'channel' },
      new Error('TIMEOUT'),
    ]) {
      respond.me = me;
      await assert.rejects(withTelegramAccount(config, run), /account|TIMEOUT/);
      assert.equal(ran, 0);
      assert.deepEqual(events.splice(0), expected);
    }
    respond.me = user;
    await assert.rejects(withTelegramAccount(config, run), /handler failure/);
    assert.equal(ran, 1);
    assert.deepEqual(events, expected);
    assert.equal(await readFile(path, 'utf8'), legacy);
  }));
it('never starts a client on cancelled, invalid, unprotected, oversized or missing inputs', () =>
  setup(async ({ config, events, path }) => {
    for (const patch of [
      { signal: globalThis.AbortSignal.abort() },
      { apiId: 0 },
      { apiHash: '' },
      { backend: 'web' },
      { style: 'unknown' },
      { account: Number(account) },
    ]) {
      await assert.rejects(
        withTelegramAccount({ ...config, ...patch }, assert.fail)
      );
    }
    if (process.platform !== 'win32') {
      await chmod(path, 0o644);
      await assert.rejects(withTelegramAccount(config, assert.fail), /private/);
      await chmod(path, 0o600);
    }
    for (const value of [
      new Session().save(),
      'invalid',
      Buffer.alloc(8193),
      Buffer.from([255]),
    ]) {
      await writeFile(path, value);
      await assert.rejects(
        withTelegramAccount(config, assert.fail),
        value.length === 8193 ? RangeError : TypeError
      );
    }
    await rm(path);
    await assert.rejects(withTelegramAccount(config, assert.fail), /Missing/);
    assert.deepEqual(events, []);
  }));
