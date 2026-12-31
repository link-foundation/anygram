import { message } from './durable-fixtures.js';
import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Bot, FileJournal, webhookCallback, InputFile } from '../src/index.js';
const hour = 3600000;
// Keep simulated sent messages distinct from their original command IDs.
const sentId = (sequence) => 100 + sequence;
const update = (id, text = '/codex', chat = 7) => ({
  update_id: id,
  message: {
    message_id: id,
    chat: { id: chat },
    from: { id: 88 },
    text,
    date: 1,
  },
});
function scenario(title, run) {
  it(title, async () => {
    const directory = mkdtempSync(join(tmpdir(), 'durable-'));
    let time = 0;
    const calls = [];
    const advance = (ms) => {
      time += ms;
    };
    const config = {
      directory,
      now: () => time,
      random: () => 0,
      sleep: advance,
    };
    const bot = (handler, invoke, settings = {}) => {
      const instance = new Bot('123:sensitive', {
        botInfo: { id: 123 },
        durability: { ...config, ...settings },
        api: {
          callApi(method, params) {
            calls.push({ method, params, time });
            return invoke
              ? invoke(method, params)
              : message(params, sentId(calls.length));
          },
        },
      });
      if (handler) {
        instance.use(handler);
      }
      return instance;
    };
    try {
      await run({ bot, calls, advance, config });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
}
scenario(
  'recovers /codex after two membership timeouts around a successful /queue in less than 30 minutes',
  async ({ bot, calls, advance }) => {
    let attempts = 0,
      handlers = 0;
    const client = bot((ctx) => {
      if (ctx.msg.text === '/codex' && ++attempts <= 2) {
        throw new Error('membership timeout');
      }
      handlers++;
      ctx.delivery.reply('private result');
    });
    client.catch(() => {});
    await client.handleUpdate(update(1));
    await client.handleUpdate(update(2, '/queue'));
    advance(1000);
    await client.recovery.reconcile();
    const before = await client.recovery.health();
    assert.equal(before.pending, 1);
    assert.equal(before.chats[0].processed, '2');
    advance(2000);
    await client.recovery.reconcile();
    await client.handleUpdate(update(1));
    assert.equal(handlers, 2);
    assert.equal(attempts, 3);
    assert.deepEqual(
      calls.map((c) => [c.time, c.params.reply_parameters.message_id]),
      [
        [0, 2],
        [3000, 1],
      ]
    );
    const health = await client.recovery.health();
    assert.equal(health.pending, 0);
    assert.doesNotMatch(
      JSON.stringify(health),
      /private|sensitive|codex|membership/
    );
  }
);
scenario(
  'a disconnected /limits progress card and a successful catcher cannot substitute for results',
  async ({ bot, calls }) => {
    let lookup = 0;
    const client = bot(
      (ctx) => {
        ctx.delivery.progress('looking up');
        lookup++;
        ctx.delivery.reply('limits');
      },
      (m, p) => {
        if (p.text === 'looking up') {
          throw new Error('TLS');
        }
        return message(p, 7);
      }
    );
    await client.handleUpdate(update(1, '/limits'));
    assert.equal(lookup, 1);
    assert.deepEqual(
      calls.map((c) => c.params.text),
      ['looking up', 'limits']
    );
    const other = bot(() => {
      throw new Error('offline');
    });
    other.catch(({ ctx }) => ctx.reply('generic error'));
    await other.handleUpdate(update(2));
    const missing = bot((ctx) => ctx.delivery.progress('only progress'));
    await missing.handleUpdate(update(3));
    const { receipts } = await client.recovery.health();
    assert.deepEqual(
      receipts.map((r) => r.status),
      ['done', 'pending', 'done']
    );
    assert.equal(receipts[2].disposition, 'missing-reply');
    assert.equal(receipts[0].intents[0].status, 'uncertain');
    assert.equal(receipts[0].intents[1].status, 'accepted');
  }
);
scenario(
  'persists a complete polling batch before shutdown and fences stale owners',
  async ({ bot, advance }) => {
    const a = bot(),
      b = bot();
    await a.recovery.lead(100);
    await assert.rejects(
      Promise.resolve().then(() => b.recovery.lead(100)),
      /polling/
    );
    await assert.rejects(a.recovery.capture([update(1), {}], { poll: true }));
    assert.equal((await a.recovery.health()).offset, undefined);
    await a.recovery.capture([update(9), update(3), update(9)], { poll: true });
    advance(101);
    assert.equal(await b.recovery.lead(100), 10);
    await assert.rejects(
      a.recovery.capture([update(10)], { poll: true }),
      /ownership/
    );
    const state = await b.recovery.health();
    assert.equal(state.offset, 10);
    assert.equal(state.pending, 2);
  }
);
scenario(
  'webhook secret precedes persistence, storage failure prevents success, redelivery dispatches once',
  async ({ bot, calls, config }) => {
    const store = new FileJournal(config.directory);
    let failed = true,
      handled = 0;
    const instance = bot(
      (ctx) => {
        handled++;
        return ctx.reply('ok');
      },
      undefined,
      {
        store: {
          transaction(k, fn) {
            if (failed) {
              throw new Error('full');
            }
            return store.transaction(k, fn);
          },
        },
      }
    );
    const handle = webhookCallback(instance, { secretToken: 'known' });
    const post = (secret) =>
      handle(
        new globalThis.Request('https://example.invalid', {
          method: 'POST',
          headers: { 'x-telegram-bot-api-secret-token': secret },
          body: JSON.stringify(update(1)),
        })
      );
    assert.equal((await post('wrong')).status, 403);
    await assert.rejects(post('known'), /full/);
    failed = false;
    assert.equal((await post('known')).status, 200);
    assert.equal((await post('known')).status, 200);
    assert.equal(calls.length, 1);
    assert.equal(handled, 1);
    instance.stop();
  }
);
scenario(
  'retries only the missing formatted attachment after a flood wait across restart',
  async ({ bot, calls, advance }) => {
    let handled = 0;
    const source = update(1);
    Object.assign(source.message, {
      business_connection_id: 'business',
      message_thread_id: 34,
    });
    const worker = bot(
      (ctx) => {
        handled++;
        ctx.delivery.reply('first', { parse_mode: 'HTML' });
        ctx.delivery.intent('sendDocument', {
          chat_id: 7,
          document: new InputFile(Buffer.from('file'), 'a.txt'),
        });
        ctx.delivery.reply('third');
      },
      (method, p) => {
        if (method === 'sendDocument') {
          throw { code: 429, message: 'retry after 8' };
        }
        return message(p, sentId(1));
      }
    );
    await worker.handleUpdate(source);
    advance(8000);
    const next = bot(() => assert.fail('reran handler'));
    await next.recovery.reconcile();
    assert.deepEqual(
      calls.map((c) => c.method),
      ['sendMessage', 'sendDocument', 'sendDocument', 'sendMessage']
    );
    assert.equal(calls[0].params.message_thread_id, 34);
    assert.equal(calls[0].params.business_connection_id, 'business');
    assert.equal(calls[0].params.parse_mode, 'HTML');
    assert.equal(
      Buffer.from(
        await calls[2].params.document.toRaw({ maxBytes: 10 })
      ).toString(),
      'file'
    );
    assert.equal(handled, 1);
    assert.equal((await next.recovery.health()).pending, 0);
  }
);
scenario(
  'recovers after 25 hours and four days, including a dead owner and competing workers',
  async ({ bot, advance, calls }) => {
    const receiver = bot(undefined, undefined, { captureOnly: true });
    await receiver.handleUpdate(update(1));
    advance(25 * hour);
    await receiver.handleUpdate(update(2));
    const a = bot((ctx) => ctx.delivery.reply('result'));
    const b = bot((ctx) => ctx.delivery.reply('result'));
    await a.recovery.claim('1');
    advance(4 * 24 * hour);
    await Promise.all([a.recovery.reconcile(), b.recovery.reconcile()]);
    await b.recovery.reconcile();
    assert.equal(calls.length, 2);
    assert.equal((await b.recovery.health()).pending, 0);
  }
);
scenario(
  'records real blind intervals, bounds trusted archive pages and prevents re-execution',
  async ({ bot, advance, calls }) => {
    const app = bot((ctx) => ctx.delivery.reply('ok'));
    await app.handleUpdate(update(1));
    advance(25 * hour);
    await app.recovery.capture([]);
    const { gaps, chats } = await app.recovery.health();
    assert.equal(chats[0].status, 'unknown');
    const archive = {
      chat: 7,
      key: gaps[0].key,
      credential: 'separate',
      consent: true,
      allowlist: [7],
      maxPages: 1,
      source: {
        authorize: () => true,
        verify: () => true,
        priorEffect: (_, event) => event.update_id === 3,
        page: ({ cursor }) => ({
          records: [
            { update: update(1) },
            { update: update(2) },
            { update: update(3) },
          ],
          next: cursor ? undefined : 'second',
          complete: !!cursor,
        }),
      },
    };
    await assert.rejects(app.recovery.backfill({ ...archive, consent: false }));
    assert.equal(await app.recovery.backfill(archive), 'pending');
    assert.equal(await app.recovery.backfill(archive), 'complete');
    await app.handleUpdate(update(3));
    await app.handleUpdate({ ...update(3), update_id: 4 });
    await app.recovery.reconcile();
    assert.equal(calls.length, 2);
    assert.equal((await app.recovery.health()).chats[0].status, 'complete');
    assert.throws(() => app.recovery.gap(-1, 1));
    advance(72 * hour);
    await app.recovery.gap(25 * hour, 97 * hour, { irrecoverable: true });
    assert.equal(
      (await app.recovery.health()).chats[0].status,
      'irrecoverable'
    );
  }
);
scenario(
  'reconciles ambiguous sends without automatic replay or handler execution',
  async ({ bot, calls, advance }) => {
    const app = bot(
      (ctx) => ctx.delivery.reply('answer'),
      () => {
        throw new Error('lost response');
      }
    );
    await app.handleUpdate(update(1));
    advance(5000);
    await app.recovery.reconcile();
    assert.equal((await app.recovery.health()).pending, 1);
    advance(60000);
    const next = bot(undefined, undefined, {
      reconcileWrite: ({ params }) => ({
        accepted: true,
        value: message(params, 41),
      }),
    });
    await next.recovery.reconcile();
    assert.equal(calls.length, 1);
    assert.equal((await app.recovery.health()).pending, 0);
  }
);
scenario(
  'validates acknowledgement sender and message and bounds reminders independently',
  async ({ bot, advance, calls }) => {
    const app = bot((ctx) => {
      if (!ctx.message) {
        return;
      }
      ctx.delivery.reply('important');
      ctx.delivery.acknowledge({ interval: 1000, reminders: 1 });
    });
    await app.handleUpdate(update(1));
    const callback = (id, sender, messageId = sentId(1)) => ({
      update_id: id,
      callback_query: {
        id: String(id),
        data: calls[0].params.reply_markup.inline_keyboard[0][0].callback_data,
        from: { id: sender },
        message: { message_id: messageId, chat: { id: 7 } },
      },
    });
    await app.handleUpdate(callback(2, 99));
    await app.handleUpdate(callback(3, 88, 1));
    advance(1000);
    await app.recovery.reconcile();
    assert.equal(calls.length, 2);
    await app.handleUpdate(callback(4, 88));
    advance(10000);
    await app.recovery.reconcile();
    assert.equal(calls.length, 2);
    assert.equal(
      (await app.recovery.health()).receipts[0].acknowledgement,
      'acknowledged'
    );
  }
);

scenario(
  'imports trusted receipts idempotently and holds incomplete imports without launching work',
  async ({ bot, calls }) => {
    const app = bot(() => assert.fail('duplicate launch'));
    const receipt = {
      result: { task: 71 },
      replies: [
        {
          method: 'sendMessage',
          params: { chat_id: 7 },
          value: message({ chat_id: 7 }, 11),
        },
      ],
    };
    assert.equal(await app.recovery.importReceipt(update(1), receipt), true);
    assert.equal(await app.recovery.importReceipt(update(1), receipt), false);
    await app.recovery.importReceipt(update(2), { result: { task: 72 } });
    await assert.rejects(
      app.recovery.importReceipt(update(3), {
        replies: [
          { method: 'sendMessage', params: { chat_id: 7 }, value: { id: 2 } },
        ],
      })
    );
    await app.handleUpdate(update(1));
    await app.handleUpdate(update(2));
    const report = await app.recovery.health();
    assert.equal(report.pending, 1);
    assert.deepEqual(
      report.receipts.map((r) => r.disposition),
      ['imported', 'missing-reply']
    );
    assert.deepEqual(report.receipts[0].intents[0].receipt.ids, ['11']);
    assert.equal(calls.length, 0);
  }
);

scenario(
  'records filtering and overrides separately from blocked, expired and unrelated results',
  async ({ bot, calls, advance }) => {
    const policy = [
      'filtered',
      'unsupported',
      'unauthorized',
      'cancelled',
      'no-reply',
    ];
    const app = bot(
      (ctx) => {
        const id = ctx.update.update_id;
        ctx.delivery.intent(
          'sendMessage',
          { chat_id: id === 8 ? 9 : 7, text: 'ok' },
          id === 7 ? { deadline: 500 } : {}
        );
      },
      (method, params) => {
        if (params.chat_id === 7) {
          throw { code: 403, message: 'blocked' };
        }
        return { message_id: 42 };
      },
      { replyPolicy: (event) => policy[event.update_id - 1] }
    );
    for (let id = 1; id <= 8; id++) {
      await app.handleUpdate(update(id));
    }
    advance(48 * hour);
    await app.recovery.reconcile();
    const { receipts, pending } = await app.recovery.health();
    assert.deepEqual(
      receipts.slice(0, 5).map((r) => r.disposition),
      policy
    );
    assert.equal(receipts[5].intents[0].status, 'revoked');
    assert.equal(receipts[6].intents[0].status, 'expired');
    assert.equal(receipts[7].disposition, 'missing-reply');
    assert.equal(pending, 3);
    assert.equal(calls.length, 2);
  }
);

scenario(
  'counts edits, callbacks and non-message events independently and authorizes business reads',
  async ({ bot, calls }) => {
    const received = [];
    const app = bot(
      (ctx) => {
        received.push(ctx.update.update_id);
      },
      () => true,
      { authorizeRead: () => true }
    );
    const first = update(1);
    first.message.business_connection_id = 'b';
    const edit = {
      update_id: 4,
      edited_message: { ...first.message, text: 'edited', edit_date: 4 },
    };
    await app.recovery.capture([
      edit,
      first,
      edit,
      { update_id: 2, poll: { id: 'x' } },
      { update_id: 3, callback_query: { id: 'y', message: first.message } },
    ]);
    await app.recovery.reconcile();
    assert.deepEqual(received.sort(), [1, 2, 3, 4]);
    await assert.rejects(bot().recovery.markRead('1'));
    assert.equal(await app.recovery.markRead('1'), true);
    const state = await app.recovery.health();
    assert.equal(state.pending, 1);
    assert.equal(state.receipts[0].markedRead, true);
    assert.equal(calls[0].method, 'readBusinessMessage');
  }
);

scenario(
  'reminder escalation survives restart and never runs a command twice',
  async ({ bot, calls, advance }) => {
    const alerts = [];
    const app = bot((ctx) => {
      ctx.delivery.reply('answer');
      ctx.delivery.acknowledge({ interval: 1000, reminders: 1 });
    });
    await app.handleUpdate(update(1));
    const next = bot(() => assert.fail('rerun'), undefined, {
      alert: (reason) => alerts.push(reason),
    });
    for (let step = 0; step < 3; step++) {
      advance(1000);
      await next.recovery.reconcile();
    }
    assert.equal(calls.length, 2);
    assert.deepEqual(alerts, ['acknowledgement-missing']);
    assert.equal(
      (await next.recovery.health()).receipts[0].acknowledgement,
      'escalated'
    );
  }
);

scenario(
  'serializes concurrent manual handlers per chat and expires queued sends before admission',
  async ({ bot, calls }) => {
    const steps = [];
    const app = bot(async (ctx) => {
      const id = ctx.update.update_id;
      steps.push(id);
      await Promise.resolve();
      ctx.delivery.intent(
        'sendMessage',
        { chat_id: 7, text: 'result' },
        id === 2 ? { deadline: 500 } : {}
      );
      steps.push(-id);
    });
    await Promise.all([
      app.handleUpdate(update(1)),
      app.handleUpdate(update(2)),
      app.handleUpdate(update(2)),
    ]);
    assert.deepEqual(steps, [1, -1, 2, -2]);
    const state = await app.recovery.health();
    assert.equal(state.receipts[1].intents[0].status, 'expired');
    assert.equal(state.limits.queued, 0);
    assert.equal(calls.length, 1);
  }
);

scenario('cancels upload snapshots before dispatch', async ({ bot, calls }) => {
  const controller = new globalThis.AbortController();
  const app = bot((ctx) =>
    ctx.api.sendDocument(
      7,
      new InputFile(() => {
        controller.abort(new Error('cancel snapshot'));
        return new Promise(() => {});
      }, 'file.txt'),
      {},
      controller.signal
    )
  );
  await assert.rejects(app.handleUpdate(update(1)), /cancel/);
  assert.equal(calls.length, 0);
});

scenario(
  'migrates existing offsets, rejects unknown schemas and retains unresolved work',
  async ({ bot, advance }) => {
    const state = { version: 1, offset: 7 };
    const store = {
      transaction(key, change) {
        return change(key.endsWith('/work') ? state : {});
      },
    };
    let runs = 0;
    const app = bot(
      (ctx) => {
        if (++runs === 1) {
          ctx.delivery.reply('ok');
        }
      },
      undefined,
      { store, retentionMs: 1000 }
    );
    assert.equal((await app.recovery.health()).offset, 7);
    assert.equal(state.version, 2);
    await app.handleUpdate(update(1));
    await app.handleUpdate(update(2));
    advance(2000);
    await app.recovery.reconcile();
    await app.handleUpdate(update(1));
    assert.equal(runs, 2);
    assert.deepEqual(
      (await app.recovery.health()).receipts.map((r) => r.key),
      ['2']
    );
    state.version = 99;
    await assert.rejects(app.recovery.health(), /schema/);
  }
);

scenario(
  'polling resumes from the committed batch even after an intake-only restart',
  async ({ bot }) => {
    const offsets = [];
    const poll = async (method, { offset }) => {
      assert.equal(method, 'getUpdates');
      offsets.push(offset);
      if (offset === 0) {
        return [update(8), update(6)];
      }
      assert.equal((await receiver.recovery.health()).pending, 2);
      return [];
    };
    const receiver = bot(undefined, poll, { captureOnly: true });
    await receiver.start({ maxPolls: 2, timeout: 1 });
    await bot(undefined, poll, { captureOnly: true }).start({
      maxPolls: 1,
      timeout: 1,
    });
    assert.deepEqual(offsets, [0, 9, 9]);
  }
);

scenario('rejects inherited keys when replaying a receipt', async ({ bot }) => {
  await assert.rejects(
    async () => bot().recovery.replay('constructor'),
    /Unavailable receipt/
  );
});

scenario(
  'expires the polling offset across empty polls and process restarts before a lower ID arrives',
  async ({ bot, advance }) => {
    const rows = (await readFile('contracts/polling.lino', 'utf8'))
      .trim()
      .split('\n')
      .slice(1);
    let previous = 0;
    let client;
    const offsets = [];
    for (const row of rows) {
      const [time, expected, ...ids] = row
        .trim()
        .split(/\s+/)
        .slice(1)
        .map(Number);
      advance(time - previous);
      previous = time;
      client = bot(
        undefined,
        (method, { offset }) => {
          assert.equal(method, 'getUpdates');
          offsets.push(offset);
          return offset === expected ? ids.map((id) => update(id)) : [];
        },
        { captureOnly: true }
      );
      await client.start({ maxPolls: 1, timeout: 1 });
    }
    assert.deepEqual(offsets, [0, 727334708, 0, 0, 117314200]);
    const state = await client.recovery.health();
    assert.equal(state.pending, 3);
    assert.equal(state.offset, 117314201);
    assert.equal(state.offsetAt, previous);
  }
);

it('expires the polling offset during slow non-durable processing', async () => {
  const offsets = [];
  const client = new Bot('123:volatile', {
    botInfo: { id: 123 },
    durability: false,
    offset: 40,
    api: {
      callApi(method, { offset }) {
        offsets.push(offset);
        return offsets.length === 1 ? [update(100)] : [update(7)];
      },
    },
  });
  await client.start({ maxPolls: 1 });
  client.offsetAt -= 24 * hour;
  await client.start({ maxPolls: 1 });
  assert.deepEqual(offsets, [40, 0]);
  assert.equal(client.offset, 8);
});

scenario(
  'stopping while a poll failure is recorded keeps the original controller aborted',
  async ({ bot, calls }) => {
    let controller;
    const client = bot(
      undefined,
      () => {
        controller = client.controller;
        throw new Error('TLS');
      },
      {
        alert() {
          client.stop();
        },
      }
    );
    await client.start({ maxPolls: 2 });
    assert.equal(calls.length, 1);
    assert.equal(client.controller, controller);
    assert.equal(controller.signal.aborted, true);
    assert.equal(client.isRunning(), false);
  }
);

scenario(
  'stopping during polling backoff ends the wait without a restart or rejection',
  async ({ bot, calls }) => {
    let waits = 0;
    const client = bot(
      undefined,
      () => {
        throw new Error('TLS');
      },
      {
        sleep(ms, signal) {
          waits++;
          assert.equal(ms, 1000);
          client.stop();
          signal.throwIfAborted();
        },
      }
    );
    await client.start({ maxPolls: 2 });
    assert.equal(waits, 1);
    assert.equal(calls.length, 1);
    assert.equal(client.isRunning(), false);
  }
);

scenario(
  'polling waits for retry_after once and preserves the cooldown if stopped',
  async ({ bot, calls, advance }) => {
    let refused = true;
    const poll = () => {
      if (refused) {
        refused = false;
        throw Object.assign(new Error('busy'), {
          code: 429,
          parameters: { retry_after: 20 },
        });
      }
      return [];
    };
    const waits = [];
    const client = bot(undefined, poll, {
      sleep(ms, signal) {
        waits.push(ms);
        advance(1000);
        client.stop();
        signal.throwIfAborted();
      },
    });
    await client.start({ maxPolls: 2 });
    assert.deepEqual(waits, [20000]);
    assert.equal(calls.length, 1);
    await bot(undefined, poll).start({ maxPolls: 1 });
    assert.deepEqual(
      calls.map(({ time }) => time),
      [0, 20000]
    );
  }
);

scenario('polling propagates an unrelated sleep error', async ({ bot }) => {
  const client = bot(
    undefined,
    () => {
      throw new Error('TLS');
    },
    {
      sleep() {
        throw new Error('clock unavailable');
      },
    }
  );
  await assert.rejects(client.start({ maxPolls: 2 }), /clock unavailable/);
});

scenario(
  'holds ambiguous effects across restarts unless lookup proves absence or supplies a result',
  async ({ bot, advance }) => {
    for (const [index, result] of [
      { absent: 'false' },
      { absent: true, value: 'queued' },
      Object.create({ absent: true }),
      { absent: true, accepted: true },
      { absent: true },
      { value: 'queued' },
    ].entries()) {
      let schedules = 0;
      async function handler(ctx) {
        await ctx.delivery.effect(
          'job',
          () => {
            if (++schedules === 1) {
              throw new Error('lost job result');
            }
            return 'queued';
          },
          () => result
        );
        ctx.delivery.disposition('no-reply');
      }
      const first = bot(handler);
      first.catch(() => {});
      await first.handleUpdate(update(index + 1));
      advance(5000);
      const resumed = bot(handler);
      resumed.catch(() => {});
      await resumed.recovery.reconcile();
      const row = (await resumed.recovery.health()).receipts.find(
        (r) => r.key === String(index + 1)
      );
      assert.equal(schedules, index === 4 ? 2 : 1);
      assert.equal(row.status, index >= 4 ? 'done' : 'uncertain');
    }
  }
);

scenario(
  'requires an unambiguous read result to confirm or repeat a missing Telegram write',
  async ({ bot, advance, calls }) => {
    for (const [index, lookup] of [
      (value) => ({ accepted: 'no', value }),
      (value) => ({ accepted: true, absent: true, value }),
      (value) => ({ absent: true, value }),
      () => Object.create({ absent: true }),
      () => ({ absent: true }),
      (value) => ({ accepted: true, value }),
    ].entries()) {
      const first = bot(
        (ctx) => ctx.delivery.reply('answer'),
        () => {
          throw new Error('lost');
        }
      );
      await first.handleUpdate(update(index + 1));
      advance(5000);
      const count = calls.length;
      const resumed = bot(undefined, undefined, {
        reconcileWrite: ({ params }) => lookup(message(params, 40)),
      });
      await resumed.recovery.reconcile();
      const row = (await resumed.recovery.health()).receipts.find(
        (r) => r.key === String(index + 1)
      );
      assert.equal(calls.length - count, index === 4 ? 1 : 0);
      assert.equal(
        row.intents[0].status,
        index >= 4 ? 'accepted' : 'uncertain'
      );
    }
  }
);
