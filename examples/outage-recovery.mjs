// Offline demo with synthetic Telegram and a separately authorized archive.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { Bot } from '../src/index.js';
import { installCommands } from './hive-mind.mjs';

const directory = mkdtempSync(join(tmpdir(), 'outage-'));
try {
  let now = 0;
  const hour = 3600000;
  const sent = [],
    jobs = new Map();
  const build = (captureOnly) =>
    new Bot('7:offline', {
      botInfo: { id: 7, username: 'demo_bot' },
      api: {
        callApi(method, p) {
          if (method === 'editMessageText') {
            return {
              message_id: p.message_id,
              chat: { id: 9 },
              from: { id: 7 },
              reply_to_message: { message_id: p.message_id + 1 },
              text: p.text,
            };
          }
          assert.equal(method, 'sendMessage');
          sent.push(p.text);
          return {
            message_id: sent.length,
            chat: { id: 9 },
            from: { id: 7 },
            text: p.text,
            reply_to_message: p.reply_parameters,
          };
        },
      },
      durability: {
        directory,
        captureOnly,
        now: () => now,
        sleep: (ms) => {
          now += ms;
        },
      },
    });
  const update = (id, date) => ({
    update_id: id,
    message: {
      chat: { id: 9, type: 'private' },
      from: { id: 3 },
      message_id: id,
      date,
      text: '/codex',
      entities: [{ type: 'bot_command', offset: 0, length: 6 }],
    },
  });
  const intake = build(true);
  await intake.handleUpdate(update(2, 0));
  now += 25 * hour;
  assert.equal((await intake.recovery.health()).retentionAlert, true);
  now += 48 * hour;
  await intake.recovery.capture([]);
  const app = build(false);
  await installCommands(app, {
    receipts: [
      {
        update: update(1, 0),
        job: { id: 1 },
        request: { chat_id: 9 },
        response: { message_id: 21, chat: { id: 9 }, from: { id: 7 } },
      },
    ],
    authorized: (ctx) => ctx.from.id === 3,
    jobs: {
      enqueueOnce(key, message) {
        assert.ok(!jobs.has(key));
        jobs.set(key, { id: message.message_id });
        return jobs.get(key);
      },
      lookup: (key) =>
        jobs.has(key) ? { value: jobs.get(key) } : { absent: true },
    },
  });
  const [{ key }] = (await app.recovery.health()).gaps;
  const credential = Symbol('separate archive credential');
  const original = update(3, 3600);
  const status = await app.recovery.backfill({
    key,
    chat: 9,
    allowlist: [9],
    consent: true,
    credential,
    source: {
      authorize: (chat, access) => chat === 9 && access === credential,
      page: ({ from, to }) => {
        assert.ok(from <= 3600000 && to > 3600000);
        return { records: [{ update: original }], complete: true };
      },
      verify: (record) => record.update === original,
      priorEffect: (_, event) => event.update_id === 1,
    },
  });
  assert.equal(status, 'complete');
  await app.recovery.reconcile();
  await app.handleUpdate(original);
  await app.handleUpdate(update(1, 0));
  assert.deepEqual(sent, ['Scheduled job 2', 'Scheduled job 3']);
  for (const id of ['2', '3']) {
    await app.recovery.updateStatus(id, {
      revision: 1,
      final: true,
      text: 'Completed',
    });
  }
  assert.equal((await app.recovery.health()).pending, 0);
  console.log(
    'Three accounted commands, two new jobs and two confirmed replies'
  );
} finally {
  rmSync(directory, { recursive: true, force: true });
}
