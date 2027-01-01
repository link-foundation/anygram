import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCommand, render } from '../src/cli/execute.js';

async function setup(test) {
  const dir = await mkdtemp(join(tmpdir(), 'anygram-webhook-'));
  try {
    await chmod(dir, 0o700);
    await writeFile(
      join(dir, 'work.lino'),
      'anygram\n  account work\n  backend native\n  role bot\n',
      { mode: 0o600 }
    );
    const env = { ANYGRAM_HOME: dir, ANYGRAM_WORK_TOKEN: 'fixture' };
    const calls = [];
    let url = 'https://example.test/private-path';
    const create = () => ({
      async callBotApi(method, params, { signal }) {
        signal.throwIfAborted();
        calls.push([method, params]);
        if (method === 'getWebhookInfo') {
          return {
            url,
            pending_update_count: 2,
            last_error_message: 'private-error',
            ip_address: 'private-address',
          };
        }
        if (method === 'getUpdates') {
          return [];
        }
        url = params.url ?? '';
        return true;
      },
    });
    const run = (...args) =>
      runCommand([...args, '--account', 'work'], { env, create });
    await test({ run, calls, env });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const consent = ['--write', '--confirm'];
const set = ['webhook', 'set'];

it('keeps private webhook details out of CLI results', () =>
  setup(async ({ run }) => {
    const info = await run('webhook', 'info');
    for (const format of ['lino', 'json']) {
      assert.doesNotMatch(render({ ...info, format }), /private-/);
    }
    assert.deepEqual(info.value, { configured: true, pending_update_count: 2 });
  }));

it('sets a private webhook with an account-specific header and explicit update filters', () =>
  setup(async ({ run, env, calls }) => {
    env.ANYGRAM_WORK_WEBHOOK_SECRET = 'private-header';
    env.ANYGRAM_WORK_WEBHOOK_URL = 'https://example.test/private-path';
    const args = [...set, '--allowed-updates', 'message,callback_query'];
    await assert.rejects(run(...args, '--write'));
    const preview = await run(...args, '--dry-run');
    assert.doesNotMatch(render(preview), /private-/);
    assert.deepEqual(calls, []);
    const result = await run(...args, ...consent);
    assert.equal(result.value, true);
    assert.deepEqual(calls, [
      [
        'setWebhook',
        {
          url: env.ANYGRAM_WORK_WEBHOOK_URL,
          secret_token: env.ANYGRAM_WORK_WEBHOOK_SECRET,
          allowed_updates: ['message', 'callback_query'],
        },
      ],
    ]);
    await run('webhook', 'delete', ...consent);
    assert.deepEqual(calls.at(-1), ['deleteWebhook', {}]);
    assert.equal((await run('webhook', 'info')).value.configured, false);
  }));

it('rejects malformed or conflicting webhook options before network access', () =>
  setup(async ({ run, env, calls }) => {
    const change = (...args) => run(...set, ...consent, '--url', ...args);
    const valid = 'https://example.test/bot';
    for (const url of [
      'http://example.test',
      'https://user@example.test',
      'broken',
      `${valid}#fragment`,
    ]) {
      await assert.rejects(change(url), TypeError);
    }
    for (const secret of ['', ' ', 'a'.repeat(257), 'not+valid']) {
      env.ANYGRAM_WORK_WEBHOOK_SECRET = secret;
      await assert.rejects(change(valid), TypeError);
    }
    delete env.ANYGRAM_WORK_WEBHOOK_SECRET;
    for (const list of [
      'message,',
      'message,message',
      'Message',
      'default,message',
    ]) {
      await assert.rejects(change(valid, '--allowed-updates', list), TypeError);
    }
    env.ANYGRAM_WORK_WEBHOOK_URL = 'https://other.test';
    await assert.rejects(change(valid), TypeError);
    assert.equal(calls.length, 0);
    delete env.ANYGRAM_WORK_WEBHOOK_URL;
    await change(valid);
    assert.deepEqual(calls[0], ['setWebhook', { url: valid }]);
  }));

it('changes persistent polling filters only with explicit consent and distinguishes default from absent', () =>
  setup(async ({ run, calls }) => {
    const args = ['listen', '--once'];
    const reset = ['--allowed-updates', 'default'];
    await assert.rejects(run(...args, ...reset), TypeError);
    await assert.rejects(
      run('webhook', 'delete', ...reset, ...consent),
      TypeError
    );
    await run(...args);
    await run(...args, ...reset, '--write');
    assert.deepEqual(calls, [
      ['getUpdates', { limit: 20, timeout: 20 }],
      ['getUpdates', { limit: 20, timeout: 20, allowed_updates: [] }],
    ]);
  }));
