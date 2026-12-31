import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bot as GrammyBot } from 'grammy';
import { Bot } from '../src/index.js';
import { evidence, classify } from '../src/receipts.js';

const command = (id = 9) => ({
  update_id: id - 8,
  message: {
    message_id: id,
    chat: { id: 7 },
    message_thread_id: 8,
    from: { id: 20 },
    text: '/limits',
  },
});
const sent = (params, id = 31) => ({
  message_id: params.message_id ?? id,
  chat: { id: params.chat_id },
  message_thread_id:
    params.message_thread_id ?? (params.message_id ? 8 : undefined),
  from: { id: 123 },
  reply_to_message: params.reply_parameters ?? { message_id: 9 },
  text: params.text,
});
function check(title, run) {
  it(title, async () => {
    const directory = mkdtempSync(join(tmpdir(), 'migration-'));
    let now = 0;
    const tick = (ms) => {
      now += ms;
    };
    const calls = [];
    const make = (handler, send = sent, options = {}, token = '123:test') => {
      const bot = new Bot(token, {
        botInfo: { id: Number(token.split(':')[0]) },
        durability: {
          directory,
          now: () => now,
          sleep: tick,
          random: () => 0,
          ...options,
        },
        api: {
          callApi(method, p) {
            calls.push([method, p]);
            return send(p, 30 + calls.length);
          },
        },
      });
      if (handler) {
        bot.use(handler);
      }
      return bot;
    };
    try {
      await run({ make, tick, calls, directory });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
}
check(
  'wrong reply is held on staged, immediate, import, retry and independent verification paths',
  async ({ make, calls, tick }) => {
    const wrong = (p) => ({
      ...sent(p),
      message_thread_id: 2,
      reply_to_message: { message_id: 41 },
      text: 'wrong',
    });
    const bot = make((ctx) => ctx.delivery.reply('new'), wrong);
    await bot.handleUpdate(command());
    const immediate = make((ctx) => ctx.reply('new'), wrong);
    await immediate.handleUpdate(command(10));
    const params = calls[0][1];
    await assert.rejects(
      bot.recovery.importReceipt(command(11), {
        replies: [{ method: 'sendMessage', params, value: wrong(params) }],
      }),
      /evidence/
    );
    let count = 0;
    const retry = make(
      (ctx) => ctx.delivery.reply('new'),
      (p) => {
        if (!count++) {
          throw { code: 429, parameters: { retry_after: 4 } };
        }
        return wrong(p);
      }
    );
    await retry.handleUpdate(command(12));
    tick(5000);
    const recovery = make(undefined, wrong, {
      reconcileWrite: ({ params: p }) => ({ accepted: true, value: wrong(p) }),
    }).recovery;
    await retry.recovery.reconcile();
    tick(65000);
    await recovery.reconcile();
    const state = await recovery.health();
    assert.equal(state.pending, 3);
    assert.equal(state.counts.verified, 0);
    assert.equal(calls.length, 4);
  }
);
check(
  'AbortError on a membership read is retried after restart',
  async ({ make, tick, calls }) => {
    let n = 0;
    const handle = (ctx) => {
      if (!n++) {
        throw Object.assign(new Error('membership timeout'), {
          name: 'AbortError',
        });
      }
      ctx.delivery.reply('new');
    };
    const bot = make(handle);
    bot.catch(() => {});
    await bot.handleUpdate(command());
    tick(5000);
    await make(handle).recovery.reconcile();
    assert.equal(n, 2);
    assert.equal(calls.length, 1);
    assert.equal((await bot.recovery.health()).pending, 0);
  }
);
check(
  'broadcast metrics use the admission window and retain the minute separately',
  async ({ make, tick }) => {
    const bot = make();
    await bot.api.sendMessage(7, 'ok');
    const usage = async () =>
      (await bot.pacing.health()).scopes.find((s) => s.key === 'broadcast');
    tick(999);
    assert.equal((await usage()).usage, 1);
    tick(1);
    assert.equal((await usage()).usage, 0);
    assert.equal((await usage()).minute.messages, 1);
    tick(59000);
    assert.equal((await usage()).minute.messages, 0);
  }
);
it('checks actual sender, topic, original, rendered content, edit and album identity', () => {
  const p = {
    chat_id: 7,
    message_thread_id: 8,
    reply_parameters: { message_id: 9 },
    parse_mode: 'HTML',
    text: '<b>yes</b>',
  };
  const ok = {
    ...sent(p),
    text: 'yes',
    entities: [{ type: 'bold', offset: 0, length: 3 }],
  };
  const verify = (patch, params = p, method = 'sendMessage') =>
    evidence(method, { ...ok, ...patch }, params, 'bot', 123);
  assert.ok(verify({}));
  for (const patch of [
    { message_id: 1e16 },
    { message_id: 2147483648 },
    { message_id: '9007199254740993' },
    { chat: { id: 6 } },
    { from: { id: 1 } },
    { business_connection_id: 'wrong' },
    { message_thread_id: 2 },
    { reply_to_message: undefined },
    { reply_to_message: { message_id: 10 } },
    { text: 'old' },
    { entities: [] },
    { direct_messages_topic: { topic_id: 8 } },
  ]) {
    assert.equal(verify(patch), undefined);
  }
  assert.equal(
    verify({}, { ...p, message_id: 30 }, 'editMessageText'),
    undefined
  );
  assert.equal(evidence('sendMessage', { message_id: 1 }, p), undefined);
  assert.equal(
    evidence(
      'sendMessage',
      { ...ok, reply_to_message: { message_id: 9, from: { id: 55 } } },
      p,
      'bot',
      123,
      { sender: '20', id: '9' }
    ),
    undefined
  );
  assert.equal(evidence('copyMessage', { message_id: 1 }, p).kind, 'limited');
  assert.equal(
    evidence('editMessageText', true, { inline_message_id: 'i' }).kind,
    'inline'
  );
  const album = (...ids) =>
    evidence(
      'sendMediaGroup',
      ids.map((message_id) => ({ ...ok, message_id, media_group_id: 'a' })),
      { ...p, media: [p, p] }
    );
  assert.ok(album(2, 3));
  assert.equal(album(2, 3, 4), undefined);
  assert.equal(album(2, 2), undefined);
});
it('checks every MTProto mapping and rejects conflicting messages and TDLib pending sends', () => {
  const p = { peer: { user_id: 10 }, message: 'ok', random_id: 4n };
  const mapping = { _: 'updateMessageID', id: 31, random_id: 4n };
  const message = { id: 31, peer_id: p.peer, out: true, message: 'ok' };
  const check = (m, map = mapping) =>
    evidence(
      'messages.sendMessage',
      { updates: [map, { message: m }] },
      p,
      'mtproto'
    );
  assert.ok(check(message));
  assert.equal(
    evidence('messages.sendMessage', message, p, 'mtproto'),
    undefined
  );
  assert.equal(check({ ...message, message: 'old' }), undefined);
  assert.equal(check(message, { ...mapping, random_id: 5n }), undefined);
  assert.equal(
    evidence('sendMessage', { ...message, sending_state: {} }, p, 'tdlib'),
    undefined
  );
});
it('uses cancellation provenance and conservatively separates transport outcomes', () => {
  for (const [e, read, write] of [
    [{ name: 'AbortError' }, 'deadline', 'uncertain'],
    [{ type: 'OPERATOR_CANCELLED' }, 'cancelled', 'uncertain'],
    [{ type: 'LEASE_LOST' }, 'lease-lost', 'uncertain'],
    [{ type: 'SHUTDOWN' }, 'shutdown', 'uncertain'],
    [{ type: 'QUEUE_FULL' }, 'governor', 'governor'],
    [{ code: 'ENOTFOUND' }, 'transport', 'transport'],
    [{ code: 'ERR_TLS_CERT_ALTNAME_INVALID' }, 'transport', 'transport'],
    [{ code: 'ECONNRESET' }, 'transport', 'uncertain'],
    [{ code: 'ECONNRESET', phase: 'before-send' }, 'transport', 'transport'],
    [{ code: 503 }, 'server', 'uncertain'],
    [{ code: 409 }, 'conflict', 'conflict'],
    [{ type: 'INVALID_RESPONSE', code: 200 }, 'invalid-response', 'uncertain'],
    [{ type: 'HISTORY_UNAVAILABLE' }, 'history', 'history'],
    [
      { ok: false, error_code: 403, description: 'blocked' },
      'revoked',
      'revoked',
    ],
    [{ code: 420, message: 'FLOOD_WAIT_5' }, 'flood', 'flood'],
  ]) {
    assert.equal(classify(e), read);
    assert.equal(classify(e, true), write);
  }
});
check(
  'exhaustion allows one delayed review then requires deliberate replay',
  async ({ make, tick }) => {
    let attempts = 0;
    const bot = make(
      () => {
        attempts++;
        throw { code: 429, parameters: { retry_after: 9 } };
      },
      undefined,
      { maxAttempts: 1, recheckMs: 100 }
    );
    bot.catch(() => {});
    await bot.handleUpdate(command());
    const row = (await bot.recovery.health()).receipts[0];
    assert.equal(row.status, 'exhausted');
    assert.equal(row.reviewAt, 9000);
    tick(9000);
    await bot.recovery.reconcile();
    tick(9000);
    await bot.recovery.reconcile();
    assert.equal(attempts, 2);
    await bot.recovery.replay('1');
    await bot.recovery.reconcile();
    assert.equal(attempts, 3);
  }
);
check(
  'accounts for weighted group and topic traffic, opt-in paid flags and opaque SDK sleeps',
  async ({ make, calls, tick }) => {
    const bot = make(undefined, () => {
      tick(100);
      return [];
    });
    await bot.api.callApi('sendMediaGroup', {
      chat_id: -1,
      message_thread_id: 3,
      media: [{}, {}],
    });
    const { scopes, sdkAttempts } = await bot.pacing.health();
    assert.equal(sdkAttempts, 'unknown');
    for (const kind of [
      'account',
      'method',
      'group',
      'chat',
      'topic',
      'broadcast',
    ]) {
      const scope = scopes.find((s) => s.kind === kind);
      assert.equal(scope.messages, 2);
      assert.equal(scope.requests, 1);
      assert.equal(scope.ageMs, 100);
    }
    assert.equal(calls[0][1].allow_paid_broadcast, undefined);
    await bot.api.sendMessage(8, 'paid', { allow_paid_broadcast: true });
    assert.equal(calls[1][1].allow_paid_broadcast, true);
  }
);

check(
  'coalesces external revisions across restart and finishes with exactly one compact edit',
  async ({ make, calls }) => {
    const bot = make((ctx) => ctx.delivery.status('running'));
    await bot.handleUpdate(command());
    const r = make().recovery;
    assert.equal((await r.health()).pending, 1);
    const update = (revision, text, extra) =>
      r.updateStatus('1', { revision, text, ...extra });
    await update(1, 'old', { defer: true });
    await update(3, 'progress', { defer: true });
    assert.equal(await update(2, 'late'), false);
    await r.reconcile();
    assert.equal((await r.health()).pending, 1);
    await update(4, 'a'.repeat(3932) + 'b'.repeat(774), {
      final: true,
      compact: 'Done',
      url: 'https://example.org/1',
    });
    assert.equal(await update(5, 'stale'), false);
    assert.deepEqual(
      calls.map(([method, p]) => [method, p.message_id, p.text]),
      [
        ['sendMessage', undefined, 'running'],
        ['editMessageText', 31, 'progress'],
        ['editMessageText', 31, 'Done\nhttps://example.org/1'],
      ]
    );
    assert.equal((await r.health()).pending, 0);
  }
);
check(
  'strict edits use compact fallback on explicit rejection but hold a lost acknowledgement',
  async ({ make, calls, tick }) => {
    const bot = make(
      (ctx) => ctx.delivery.status('start'),
      (p) => {
        if (p.parse_mode) {
          throw { code: 400, message: "can't parse entities" };
        }
        if (p.text === 'finished') {
          throw new Error('lost');
        }
        return sent(p);
      }
    );
    await bot.handleUpdate(command());
    const r = bot.recovery;
    await r.updateStatus('1', {
      revision: 1,
      text: '<b>broken',
      parse_mode: 'HTML',
      compact: 'progress',
      url: 'https://example.org',
    });
    await r.reconcile();
    await r.updateStatus('1', { revision: 2, text: 'finished', final: true });
    tick(61000);
    await r.reconcile();
    assert.equal(calls.length, 4);
    assert.equal(calls[2][1].text, 'progress\nhttps://example.org');
    assert.ok(calls.slice(1).every(([method]) => method === 'editMessageText'));
    assert.equal((await r.health()).pending, 1);
  }
);
check(
  'logical ownership survives joining peers, distinct update IDs, edits and authorization retries',
  async ({ make, tick }) => {
    const scheduled = [];
    let allowed = true,
      attempts = 0;
    const handle = async (ctx) => {
      if (++attempts === 1) {
        throw Object.assign(new Error('acl'), { name: 'AbortError' });
      }
      if (!allowed) {
        ctx.delivery.disposition('unauthorized');
        return;
      }
      if (!(await ctx.delivery.claim('pool'))) {
        return;
      }
      await ctx.delivery.effect('queue', (key) => {
        scheduled.push(key);
        return key;
      });
      ctx.delivery.disposition('no-reply');
    };
    const a = make(handle),
      b = make(handle, undefined, {}, '456:test');
    a.catch(() => {});
    await a.handleUpdate(command());
    assert.equal(scheduled.length, 0);
    await b.handleUpdate({ ...command(), update_id: 20 });
    tick(5000);
    await a.recovery.reconcile();
    await b.handleUpdate(command(10));
    allowed = false;
    await a.handleUpdate(command(11));
    allowed = true;
    const edit = {
      update_id: 4,
      edited_message: { ...command().message, edit_date: 99 },
    };
    await a.handleUpdate(edit);
    await b.handleUpdate({ ...edit, update_id: 22 });
    assert.equal(new Set(scheduled).size, 3);
  }
);
check(
  'only uncommitted ownership can be taken over after lease loss',
  async ({ make, tick }) => {
    const handle = async (ctx) => {
      if (await ctx.delivery.claim('pool')) {
        throw new Error('crash');
      }
    };
    const a = make(handle);
    a.catch(() => {});
    await a.handleUpdate(command());
    tick(61000);
    const b = make(
      async (ctx) => {
        assert.equal(await ctx.delivery.claim('pool'), true);
        ctx.delivery.reply('new');
      },
      (p) => ({ ...sent(p), from: { id: 456 } }),
      {},
      '456:test'
    );
    await b.handleUpdate({ ...command(), update_id: 2 });
    await a.recovery.reconcile();
    assert.equal((await b.recovery.health()).pending, 0);
    assert.equal(
      (await a.recovery.health()).receipts[0].disposition,
      'filtered'
    );
  }
);
check(
  'unchanged cancellation is checked against the last verified body and deleted targets stay unresolved',
  async ({ make, calls }) => {
    const bot = make(
      (ctx) => ctx.delivery.status('stop'),
      (p) => {
        if (!p.message_id) {
          return sent(p);
        }
        throw {
          code: 400,
          message:
            p.text === 'stop'
              ? 'message is not modified'
              : 'message to edit not found',
        };
      }
    );
    await bot.handleUpdate(command());
    await bot.recovery.updateStatus('1', {
      revision: 1,
      text: 'stop',
      cancel: true,
    });
    await bot.handleUpdate(command(10));
    await bot.recovery.updateStatus('2', {
      revision: 1,
      text: 'done',
      final: true,
    });
    const health = await bot.recovery.health();
    assert.equal(health.receipts[0].disposition, 'cancelled');
    assert.equal(health.receipts[1].intents[1].status, 'rejected');
    assert.equal(health.pending, 1);
    assert.equal(calls.length, 4);
  }
);

check(
  'delivery policy rechecks topic ACL after a flood wait and stops on revocation',
  async ({ make, tick, calls }) => {
    let allowed = true;
    const bot = make(
      (ctx) => ctx.delivery.reply('secret'),
      () => {
        throw { code: 429, parameters: { retry_after: 3 } };
      },
      {
        authorizeDelivery: (update) =>
          allowed && update.message.message_thread_id === 8,
      }
    );
    await bot.handleUpdate(command());
    allowed = false;
    tick(4000);
    await bot.recovery.reconcile();
    assert.equal(calls.length, 1);
    assert.equal(
      (await bot.recovery.health()).receipts[0].intents[0].status,
      'revoked'
    );
  }
);

check(
  'imports partial work, pending effects, callbacks and gaps once across handoff, restart and rollback',
  async ({ make, calls, tick }) => {
    const params = {
      chat_id: 7,
      message_thread_id: 8,
      text: 'first',
      reply_parameters: { message_id: 9 },
    };
    const part = { params, method: 'sendMessage', value: sent(params) };
    const snapshot = {
      version: 1,
      offset: 40,
      gaps: [{ from: 0, to: 500, chat: 7 }],
      cooldowns: [{ method: 'sendMessage', params, until: 7000 }],
      records: [
        {
          update: command(),
          replies: [
            part,
            {
              method: 'sendMessage',
              params: { ...params, text: 'second' },
              status: 'pending',
            },
          ],
          ack: { token: 'ack:known' },
        },
        {
          update: command(10),
          state: 'pending',
          effects: [{ name: 'schedule', status: 'started', key: 'old-effect' }],
        },
        { update: command(11), state: 'retired' },
        { update: command(12), state: 'filtered' },
        {
          update: command(13),
          replies: [{ method: 'sendMessage', params, status: 'uncertain' }],
        },
        {
          update: command(14),
          replies: [
            {
              ...part,
              params: { ...params, reply_parameters: { message_id: 14 } },
              value: { ...part.value, reply_to_message: { message_id: 14 } },
            },
          ],
          ack: { token: 'ack:past', status: 'acknowledged' },
        },
      ],
    };
    let handlers = 0;
    const process = async (ctx) => {
      handlers++;
      const result = await ctx.delivery.effect(
        'schedule',
        () => assert.fail('duplicate launch'),
        (key) => {
          assert.equal(key, 'old-effect');
          return { value: 'scheduled' };
        }
      );
      ctx.delivery.reply(result);
    };
    const old = make(process, undefined, { consumer: 'legacy' }).recovery;
    const first = make(process).recovery;
    await first.capture([]);
    tick(1000);
    assert.equal(await first.transfer('anygram', 'legacy'), true);
    const plan = await first.importWork(snapshot, { dryRun: true });
    assert.equal(plan.insert.length, 6);
    assert.equal((await first.health()).receipts.length, 0);
    assert.deepEqual(await first.importWork(snapshot), plan);
    const next = make(process).recovery;
    assert.equal((await next.importWork(snapshot)).existing.length, 6);
    assert.deepEqual(
      (
        await next.importWork({
          ...snapshot,
          records: [{ update: command(), state: 'pending' }],
        })
      ).conflicts,
      ['1']
    );
    assert.equal(await next.transfer('legacy', 'anygram'), true);
    await Promise.all([old.reconcile(), next.reconcile()]);
    assert.equal(handlers, 1);
    assert.deepEqual(
      calls.map(([, p]) => p.text),
      ['second', 'scheduled']
    );
    const state = await next.health();
    assert.equal(state.offset, 40);
    assert.equal(state.gaps.length, 1);
    assert.equal(state.receipts.at(-1).acknowledgement, 'acknowledged');
    assert.equal(state.receipts[0].acknowledgement, 'waiting');
    assert.equal(await next.transfer('anygram', 'legacy'), true);
    await old.reconcile();
    assert.equal(calls.length, 2);
  }
);
check(
  'keeps holes visible around mixed updates and detects a stalled poll before takeover',
  async ({ make, tick }) => {
    const receiver = make(undefined, undefined, { captureOnly: true }).recovery;
    await receiver.lead(500);
    const mixed = [
      command(),
      command(10),
      {
        update_id: 3,
        edited_message: {
          ...command().message,
          edit_date: 15,
          text: 'revision',
        },
      },
      {
        update_id: 4,
        channel_post: {
          chat: { id: -7 },
          message_id: 7,
          document: { file_id: 'doc' },
        },
      },
      {
        update_id: 5,
        business_message: {
          ...command().message,
          business_connection_id: 'b',
          text: 'incoming',
        },
      },
      {
        update_id: 6,
        callback_query: {
          id: 'stale',
          data: 'ack:stale',
          message: command().message,
        },
      },
    ];
    await receiver.capture(mixed, { poll: true });
    tick(1000);
    assert.equal((await receiver.health()).stalled, true);
    const bot = make((ctx) => {
      if (ctx.update.update_id === 1) {
        throw new Error('offline');
      }
      ctx.delivery.disposition('no-reply');
    });
    bot.catch(() => {});
    assert.equal(await bot.recovery.lead(500), 7);
    await bot.recovery.reconcile();
    const state = await receiver.health();
    assert.equal(state.receipts.length, 6);
    assert.equal(state.chats[0].processed, '10');
    assert.deepEqual(state.chats[0].holes, ['9']);
    assert.equal(state.receipts[0].diagnostics[0].retryable, true);
  }
);
check(
  'queue saturation preserves a waiting peer and permits unrelated sends',
  async ({ make, tick, calls }) => {
    let release, entered;
    const waiting = new Promise((resolve) => {
      entered = resolve;
    });
    const bot = make(undefined, sent, {
      maxQueue: 1,
      sleep(ms) {
        entered();
        return new Promise((resolve) => {
          release = () => {
            tick(ms);
            resolve();
          };
        });
      },
    });
    await bot.api.sendMessage(7, 'first');
    const queued = bot.api.sendMessage(7, 'second');
    await waiting;
    try {
      await assert.rejects(bot.api.sendMessage(7, 'third'), {
        type: 'QUEUE_FULL',
      });
      await bot.api.sendMessage(8, 'other');
    } finally {
      release();
      await queued;
    }
    assert.deepEqual(
      calls.map(([, p]) => p.text),
      ['first', 'other', 'second']
    );
  }
);
check(
  'checks authorization at the send boundary after local pacing',
  async ({ make, tick, calls }) => {
    let authorized = true;
    const bot = make((ctx) => ctx.delivery.reply('result'), sent, {
      sleep(ms) {
        authorized = false;
        tick(ms);
      },
      authorizeDelivery: () => authorized,
    });
    await bot.api.sendMessage(7, 'prior');
    await bot.handleUpdate(command());
    assert.equal(calls.length, 1);
    const [row] = (await bot.recovery.health()).receipts;
    assert.equal(row.intents[0].status, 'revoked');
  }
);
it('rejects conflicting album targets and mixed media groups', () => {
  const p = {
    chat_id: 7,
    reply_parameters: { message_id: 9 },
    media: [{}, {}],
  };
  const first = { ...sent(p, 1), media_group_id: 'a' };
  const second = { ...sent(p, 2), media_group_id: 'a' };
  const verify = (patch) =>
    evidence('sendMediaGroup', [first, { ...second, ...patch }], p, 'bot', 123);
  assert.ok(verify({ reply_to_message: undefined }));
  assert.equal(verify({ reply_to_message: { message_id: 10 } }), undefined);
  assert.equal(verify({ media_group_id: 'b' }), undefined);
  for (const media_group_id of [undefined, null, '', 1]) {
    const parts = [first, second].map((m) => ({ ...m, media_group_id }));
    assert.equal(evidence('sendMediaGroup', parts, p, 'bot', 123), undefined);
  }
  assert.equal(
    evidence('sendMediaGroup', [first], { ...p, media: [{}] }),
    undefined
  );
  const ids = { message_ids: [1, 2] };
  for (const operation of ['copyMessages', 'forwardMessages']) {
    const receipt = (id) =>
      evidence(operation, [{ message_id: 3 }, { message_id: id }], ids);
    assert.equal(receipt(4).kind, 'limited');
    assert.equal(receipt(2147483648), undefined);
    assert.equal(receipt(3), undefined);
  }
});
check(
  'keeps limited acceptances separate from independently verified results',
  async ({ make }) => {
    const bot = make(
      (ctx) =>
        ctx.delivery.intent('copyMessage', {
          chat_id: 7,
          message_thread_id: 8,
          from_chat_id: 4,
          message_id: 11,
          reply_parameters: { message_id: 9 },
        }),
      () => ({ message_id: 31 })
    );
    await bot.handleUpdate(command());
    const health = await bot.recovery.health();
    assert.equal(health.pending, 1);
    assert.equal(health.receipts[0].accepted, true);
    assert.equal(health.receipts[0].replied, false);
    assert.equal(health.counts.verified, 0);
  }
);
check(
  'grammY and Anygram inspect the same updates through a shared writer fence',
  async ({ make, calls }) => {
    const legacy = new GrammyBot('123:test', {
      botInfo: { id: 123, username: 'test_bot' },
    });
    const legacyInspected = [];
    const gate = make((ctx) => ctx.delivery.reply('legacy'), sent, {
      consumer: 'legacy',
    });
    legacy.use(async (ctx) => {
      legacyInspected.push(ctx.update.update_id);
      await gate.handleUpdate(ctx.update);
    });
    const current = make((ctx) => ctx.delivery.reply('current'));
    const overlap = async (update) => {
      await Promise.all([
        legacy.handleUpdate(update),
        current.handleUpdate(update),
      ]);
    };
    await overlap(command());
    assert.equal(await current.recovery.transfer('anygram', 'legacy'), true);
    await overlap(command());
    await overlap(command(10));
    assert.equal(await current.recovery.transfer('legacy', 'anygram'), true);
    await overlap(command(10));
    assert.deepEqual(legacyInspected, [1, 1, 2, 2]);
    assert.deepEqual(
      calls.map(([, p]) => p.text),
      ['current', 'legacy']
    );
  }
);
check(
  'replays verified channel and business edits with attachments while holding unknown coverage',
  async ({ make, tick }) => {
    const handled = [];
    const bot = make((ctx) => {
      handled.push(ctx.update);
      ctx.delivery.disposition('no-reply');
    });
    await bot.recovery.capture([]);
    tick(4000);
    const key = await bot.recovery.gap(0, 4000, { chat: 7 });
    const body = {
      chat: { id: 7 },
      message_id: 4,
      document: { file_id: 'archived' },
      date: 1,
    };
    const records = [
      { update: { update_id: 1, channel_post: body } },
      {
        update: {
          update_id: 2,
          edited_business_message: {
            ...body,
            business_connection_id: 'b',
            edit_date: 2,
          },
        },
      },
    ];
    const source = {
      authorize: () => true,
      verify: (r) => records.includes(r),
      priorEffect: () => false,
      page: () => ({ records }),
    };
    assert.equal(
      await bot.recovery.backfill({
        key,
        chat: 7,
        credential: 'archive',
        allowlist: [7],
        consent: true,
        source,
      }),
      'unknown'
    );
    await bot.recovery.reconcile();
    assert.equal(handled.length, 2);
    assert.ok(
      handled.some((u) => u.channel_post?.document.file_id === 'archived')
    );
    assert.ok(handled.some((u) => u.edited_business_message?.edit_date === 2));
    assert.ok(
      (await bot.recovery.health()).chats.every((c) => c.status === 'unknown')
    );
  }
);
check(
  'emits opt-in diagnostics without payloads or raw error messages',
  async ({ make }) => {
    const events = [];
    const bot = make(
      () => {
        throw new Error('private details');
      },
      sent,
      { trace: (entries) => events.push(...entries) }
    );
    bot.catch(() => {});
    await bot.handleUpdate(command());
    assert.equal(events.length, 1);
    assert.equal(events[0].stage, 'handler');
    assert.equal(events[0].receipt, '1');
    assert.doesNotMatch(JSON.stringify(events), /private|limits|123:test/);
  }
);

check(
  'Hive Mind dispatches only owned commands, preserving arguments and durable jobs',
  async ({ make, calls }) => {
    const { installCommands, reportJob } =
      await import('../examples/hive-mind.mjs');
    const jobs = [];
    const bot = make();
    bot.botInfo = { id: 123, username: 'HelperBot' };
    const cancelled = [];
    await installCommands(bot, {
      receipts: [],
      tools: ['claude'],
      authorized: (ctx) => ctx.from?.id === 20,
      jobs: {
        enqueueOnce(key, msg, updateKey, args) {
          jobs.push({ key, msg, updateKey, ...args });
          return { id: updateKey };
        },
      },
      queue: {
        list: () => ({
          summary: 'Queued',
          buttons: [[{ text: 'Cancel', callback_data: 'cancel:1' }]],
        }),
        cancelOnce(key, id) {
          cancelled.push(id);
          return { summary: 'Cancelled' };
        },
      },
    });
    const update = (id, word) => {
      const u = command(id + 8);
      u.message.text = `${word}  —tool 🙂`;
      u.message.entities = [
        { type: 'bot_command', offset: 0, length: word.length },
      ];
      return u;
    };
    for (const [i, word] of [
      '/solve',
      '/solve',
      '/fix@helperbot',
      '/resume',
      '/claude',
      '/codex',
      '/queue',
      '/cancel',
      '/solve@other',
    ].entries()) {
      const u = update(i + 1, word);
      await bot.handleUpdate(u);
      await bot.handleUpdate(u);
    }
    assert.equal(jobs.length, 6);
    assert.equal(new Set(jobs.map((j) => j.key)).size, 6);
    for (const j of jobs) {
      assert.equal(j.args, '—tool 🙂');
      assert.equal(j.msg.text.slice(j.offset), j.args);
    }
    assert.equal(
      calls[6][1].reply_markup.inline_keyboard[0][0].callback_data,
      'cancel:1'
    );
    const cb = {
      update_id: 10,
      callback_query: {
        id: 'abc',
        from: { id: 20 },
        data: 'cancel:1',
        message: command().message,
      },
    };
    await bot.handleUpdate(cb);
    await bot.handleUpdate(cb);
    assert.deepEqual(cancelled, ['—tool 🙂', '1']);
    assert.equal(calls.at(-1)[0], 'answerCallbackQuery');
    await reportJob(make(), {
      updateKey: '1',
      revision: 2,
      report: 'x'.repeat(3932) + 'y'.repeat(774),
      summary: 'Resume 1',
      url: 'https://example.org/issue',
      done: true,
    });
    assert.equal(calls.at(-1)[1].text, 'Resume 1\nhttps://example.org/issue');
    assert.equal(calls.at(-1)[1].message_id, 31);
  }
);

check(
  'preserves polling age across handoff and rejects a stale high cursor',
  async ({ make, tick }) => {
    const runtime = make().recovery;
    const snapshot = { version: 1, offset: 90, offsetAt: 0, records: [] };
    await runtime.importWork(snapshot);
    tick(86399999);
    await runtime.importWork(snapshot);
    assert.equal(await runtime.lead(5000), 90);
    tick(1);
    assert.equal(await runtime.lead(5000), 0);
    await runtime.capture([command()], { poll: true });
    await runtime.importWork(snapshot);
    assert.equal(await runtime.lead(5000), 2);
    await assert.rejects(
      runtime.importWork({ ...snapshot, offsetAt: 86400001 }),
      RangeError
    );
    await runtime.release();
  }
);
