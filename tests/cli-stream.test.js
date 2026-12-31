import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCommand } from '../src/cli/execute.js';
import { createClient } from '../src/factory.js';
import { decodeRecord } from '../src/records.js';

const once = ['--once'];
const batches = ['--batches', '2', '--write', '--confirm'];
const update = (id) => ({
  update_id: id,
  message: { message_id: 9, text: 'line\n🌟', chat: { id: -1001234567890 } },
});

async function fixture(test) {
  const dir = await mkdtemp(join(tmpdir(), 'anygram-stream-'));
  try {
    await chmod(dir, 0o700);
    const profile = (id) =>
      writeFile(
        join(dir, 'work.lino'),
        `anygram\n  account work\n  role bot\n  backend native\n${
          id ? `  identity ${id}\n` : ''
        }`,
        { mode: 0o600 }
      );
    await profile(7);
    const env = { ANYGRAM_HOME: dir, ANYGRAM_WORK_TOKEN: '7:fixture' };
    const calls = [];
    const records = [];
    const run = (
      args,
      {
        id = 7,
        signal,
        poll = () => [],
        emit = (record) => records.push(record),
      } = {}
    ) =>
      runCommand(['listen', '--account', 'work', '--stream', ...args], {
        env,
        signal,
        emit,
        async create(options) {
          const client = await createClient(options);
          client.getMe = () => ({ id, is_bot: true });
          client.callBotApi = (method, params, context) => {
            assert.equal(method, 'getUpdates');
            assert.equal(context.signal.aborted, false);
            calls.push(params);
            return poll(params, client.recovery);
          };
          return client;
        },
      });
    await test({ run, calls, records, profile });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

it('streams a read-only batch in the selected codec without acknowledging updates', () =>
  fixture(async ({ run, calls, records }) => {
    for (const format of ['lino', 'json']) {
      assert.deepEqual(
        await run([...once, '--format', format], {
          poll: () => [update(1), update(2)],
        }),
        { streamed: true }
      );
      assert.deepEqual(
        records.splice(0).map((line) => {
          assert.doesNotMatch(line, /[\r\n]/);
          return decodeRecord(line, format);
        }),
        [update(1), update(2)]
      );
      assert.equal(Object.hasOwn(calls.at(-1), 'offset'), false);
    }
    for (const rows of [
      null,
      [{}],
      [update(-1)],
      [update(Number.MAX_SAFE_INTEGER)],
      [update(1), update(2)],
    ]) {
      await assert.rejects(
        run([...once, '--limit', '1'], { poll: () => rows }),
        { type: 'INVALID_RESPONSE' }
      );
    }
    assert.deepEqual(records, []);
  }));

it('requires explicit consumption, identity and bounded batch counts', () =>
  fixture(async ({ run, profile, calls }) => {
    for (const args of [
      [],
      ['--batches', '2'],
      batches.slice(0, -1),
      [...once, ...batches],
      ...['0', '-1', '101', '0.5'].map((n) => [
        '--batches',
        n,
        '--write',
        '--confirm',
      ]),
    ]) {
      await assert.rejects(run(args), TypeError);
    }
    await assert.rejects(run(batches, { id: 8 }), { type: 'ACCOUNT_MISMATCH' });
    await profile();
    await assert.rejects(run(batches), TypeError);
    assert.deepEqual(calls, []);
  }));

it('commits inbox and cursor before the next poll, resumes and fences a different identity', () =>
  fixture(async ({ run, profile, calls, records }) => {
    const poll = async ({ offset }, recovery) => {
      if (offset === undefined) {
        return [update(100), update(102)];
      }
      assert.equal(records.length, 2);
      assert.equal(await recovery.tx((s) => Object.keys(s.rows).length), 2);
      return [];
    };
    await run(batches, { poll });
    await run(batches, { poll });
    assert.deepEqual(
      calls.map((p) => p.offset),
      [undefined, 103, 103, 103]
    );
    await profile(8);
    await assert.rejects(run(batches, { id: 8 }), TypeError);
    assert.equal(calls.length, 4);
  }));

it('waits for the sink, rejects competing polls and releases the lease on interruption', () =>
  fixture(async ({ run, calls }) => {
    const controller = new globalThis.AbortController();
    let delivered;
    const first = new Promise((resolve) => {
      delivered = resolve;
    });
    const pending = run(batches, {
      signal: controller.signal,
      poll: () => [update(5), update(6)],
      emit: () => {
        delivered();
        return new Promise(() => {});
      },
    });
    await first;
    try {
      await assert.rejects(run(batches), { type: 'POLLING_CONFLICT' });
    } finally {
      controller.abort();
    }
    await assert.rejects(pending, { name: 'AbortError' });
    await assert.rejects(
      run(batches, {
        poll: () => [update(5)],
        emit: () => {
          throw new Error('pipe closed');
        },
      }),
      /pipe closed/
    );
    await run(batches, { poll: ({ offset }) => (offset ? [] : [update(5)]) });
    assert.deepEqual(
      calls.map((p) => p.offset),
      [undefined, undefined, undefined, 6]
    );
  }));
