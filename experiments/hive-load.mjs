// Finite contention probe for the durable Hive Mind example. No Telegram access.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { Bot } from '../src/index.js';
import { installCommands, reportJob } from '../examples/hive-mind.mjs';
import { message } from '../tests/durable-fixtures.js';

const limitsChat = -1001234567890;

function command(id, chat, text, date = Math.floor(Date.now() / 1000)) {
  return {
    update_id: id,
    message: {
      message_id: id,
      from: { id: 99 },
      chat: { id: chat, type: chat === limitsChat ? 'supergroup' : 'private' },
      ...(chat === limitsChat && {
        message_thread_id: 7,
        is_topic_message: true,
      }),
      text,
      date,
      entities: text.startsWith('/')
        ? [{ type: 'bot_command', offset: 0, length: text.length }]
        : [],
    },
  };
}

// Exercise the real bounded backfill, including prior-effect checks and cursor
// commits. Keep the last page open until an unrelated chat gets its reply.
async function history(runtime, key, importing, release) {
  let pages = 0;
  const status = await runtime.backfill({
    chat: 9,
    key,
    consent: true,
    allowlist: [9],
    credential: 'offline',
    limit: 4,
    maxPages: 3,
    source: {
      authorize: (chat) => chat === 9,
      verify: () => true,
      priorEffect: () => true,
      async page({ cursor, limit, from }) {
        assert.equal(cursor, pages ? String(pages) : undefined);
        if (++pages === 3) {
          importing.resolve();
          await release;
        }
        return {
          records: Array.from({ length: limit }, (_, i) => ({
            update: command(
              100 + pages * limit + i,
              9,
              'history',
              Math.ceil(from / 1000)
            ),
          })),
          next: pages < 3 ? String(pages) : undefined,
          complete: pages === 3,
        };
      },
    },
  });
  assert.equal(status, 'complete');
  return pages;
}

export async function mixedLoad(directory, pressure, probe) {
  const edits = [];
  const reply = [];
  const jobs = [];
  const release = Promise.withResolvers();
  const queued = Promise.withResolvers();
  const uploading = Promise.withResolvers();
  const importing = Promise.withResolvers();
  let offset = 0;
  const bot = new Bot('123:offline', {
    botInfo: { id: 123, username: 'HelperBot' },
    durability: { directory, now: () => Date.now() + offset },
    api: {
      callApi(method, params) {
        if (method === 'editMessageText') {
          const target = reply[params.message_id - 1001];
          assert.equal(params.chat_id, target.chat_id);
          edits.push(params.message_id);
          return message({ ...target, ...params }, params.message_id);
        }
        assert.equal(method, 'sendMessage');
        reply.push(params);
        return message(params, 1000 + reply.length);
      },
    },
  });
  await installCommands(bot, {
    receipts: [],
    authorized: () => true,
    limits: () => ({ summary: 'Capacity available' }),
    jobs: {
      async enqueueOnce(key, _, id) {
        jobs.push(key);
        queued.resolve();
        await release.promise;
        return { id };
      },
    },
  });
  // Start the journal just before the synthetic outage.
  offset = -25000;
  await bot.recovery.capture([]);
  offset = 0;
  const now = Date.now();
  const key = await bot.recovery.gap(now - 20000, now, { chat: 9 });
  const backlog = bot.handleUpdate(command(1, 8, '/solve'));
  const importingTask = history(bot.recovery, key, importing, release.promise);
  const media = probe(async () => {
    uploading.resolve();
    await release.promise;
  });
  const tasks = [backlog, importingTask, media];
  const deadline = Promise.withResolvers();
  const timer = globalThis.setTimeout(
    () => deadline.reject(new Error('Mixed workload stalled')),
    15000
  );
  let limitsMs;
  try {
    await Promise.race([
      Promise.all([queued.promise, uploading.promise, importing.promise]),
      deadline.promise,
      ...tasks.map(async (task) => {
        await task;
        throw new Error('Background work finished before the probe');
      }),
    ]);
    const blocked = bot.handleUpdate(command(2, 8, '/solve'));
    const load = pressure();
    tasks.push(blocked, load);
    const start = performance.now();
    const limits = bot.handleUpdate(command(3, limitsChat, '/limits'));
    tasks.push(limits);
    await Promise.race([
      limits,
      deadline.promise,
      new Promise((_, reject) => {
        blocked.catch(reject);
        load.catch(reject);
      }),
    ]);
    limitsMs = performance.now() - start;
    assert.equal(jobs.length, 1);
    assert.equal(reply.length, 1);
    assert.equal(reply[0].chat_id, limitsChat);
    assert.equal(reply[0].message_thread_id, 7);
    assert.equal(reply[0].reply_parameters.message_id, 3);
    assert.equal(reply[0].text, 'Capacity available');
  } finally {
    globalThis.clearTimeout(timer);
    release.resolve();
    await Promise.allSettled(tasks);
  }
  await Promise.all(tasks);
  assert.equal(jobs.length, 2);
  assert.equal(new Set(jobs).size, 2);
  assert.deepEqual(
    reply.map((p) => p.reply_parameters.message_id),
    [3, 1, 2]
  );
  assert.equal((await bot.recovery.health()).pending, 2);
  for (const updateKey of ['1', '2']) {
    const job = { updateKey, revision: 1, report: 'Complete', done: true };
    assert.equal(await reportJob(bot, job), true);
    assert.equal(await reportJob(bot, job), false);
  }
  assert.deepEqual(edits, [1002, 1003]);
  assert.equal((await bot.recovery.health()).pending, 0);
  return { limitsMs, historyPages: await importingTask, ...(await media) };
}
