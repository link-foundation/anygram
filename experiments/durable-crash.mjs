// Node-only process-death contract. Keep each child small and sequential.
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  existsSync,
  readFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { Bot, WorkerJournal } from '../src/index.js';

const [script, root, stop] = process.argv.slice(1);
const update = {
  update_id: 1,
  message: { message_id: 11, chat: { id: 7 }, from: { id: 8 }, text: '/run' },
};
async function exercise(directory, cut, restart) {
  const journal = new WorkerJournal(directory);
  let boundary = 0;
  const checkpoint = () => {
    if (++boundary === cut) {
      process.exit(77);
    }
  };
  const store = {
    async transaction(key, change) {
      checkpoint();
      const value = await journal.transaction(key, change);
      checkpoint();
      return value;
    },
  };
  const path = (name) => join(directory, name);
  const once = (name, value) => {
    checkpoint();
    writeFileSync(path(name), value, { flag: 'wx' });
    checkpoint();
  };
  const response = {
    message_id: 12,
    chat: { id: 7 },
    from: { id: 7 },
    text: 'scheduled',
    reply_to_message: { message_id: 11 },
  };
  const bot = new Bot('7:example', {
    botInfo: { id: 7 },
    api: {
      callApi(method, params) {
        assert.equal(method, 'sendMessage');
        once('reply', params.reply_markup.inline_keyboard[0][0].callback_data);
        return response;
      },
    },
    durability: {
      store,
      now: () => (restart ? 120000 : 0),
      reconcileWrite: () =>
        existsSync(path('reply'))
          ? { accepted: true, value: response }
          : { absent: true },
    },
  });
  bot.use(async (ctx) => {
    assert.equal(ctx.msg.text, '/run');
    writeFileSync(path('handlers'), '1', { flag: 'a' });
    const job = await ctx.delivery.effect(
      'launch',
      (key) => {
        once('launch', key);
        return key;
      },
      (key) => {
        if (!existsSync(path('launch'))) {
          return { absent: true };
        }
        assert.equal(readFileSync(path('launch'), 'utf8'), key);
        return { value: key };
      }
    );
    ctx.delivery.result(job);
    ctx.delivery.reply('scheduled');
    ctx.delivery.acknowledge();
  });
  const runtime = bot.recovery;
  const offset = await runtime.lead(60000);
  if (!offset) {
    await runtime.capture([update], { poll: true });
  }
  await runtime.reconcile();
  await runtime.capture(
    [
      {
        update_id: 2,
        callback_query: {
          id: 'a',
          data: readFileSync(path('reply'), 'utf8'),
          from: { id: 8 },
          message: { message_id: 12, chat: { id: 7 } },
        },
      },
    ],
    { poll: true }
  );
  await runtime.release();
  if (restart) {
    const report = await runtime.health();
    assert.equal(report.offset, 3);
    assert.equal(report.pending, 0);
    assert.equal(report.receipts.length, 2);
    assert.equal(report.receipts[0].acknowledgement, 'acknowledged');
    assert.equal(report.receipts[0].intents[0].status, 'accepted');
    const handlers = readFileSync(path('handlers'), 'utf8').length;
    assert.ok(handlers === 1 || handlers === 2);
    assert.ok(report.receipts[0].attempts >= handlers);
    if (handlers === 2) {
      assert.equal(report.receipts[0].attempts, 2);
    }
  }
  return boundary;
}
if (root) {
  await exercise(root, Number(stop), false);
} else {
  const directory = mkdtempSync(join(tmpdir(), 'crash-contract-'));
  try {
    const total = await exercise(join(directory, 'baseline'), 0, false);
    assert.ok(total > 8 && total < 100);
    for (let n = 1; n <= total; n++) {
      const sample = join(directory, String(n));
      const child = spawnSync(
        process.execPath,
        ['--max-old-space-size=96', script, sample, String(n)],
        { encoding: 'utf8' }
      );
      assert.equal(child.status, 77, `boundary ${n} ${child.stderr}`);
      await exercise(sample, 0, true);
    }
    console.log(`Verified ${total} process death boundaries`);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
