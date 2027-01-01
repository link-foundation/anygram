import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { Bot, Telegraf } from '../src/index.js';
import { isolatedJournal } from './fixtures/durability.js';
import { installCommands, reportJob } from '../examples/hive-mind.mjs';

function fixture(Type, store = isolatedJournal(), read) {
  const calls = [];
  const bot = new Type('123:fixture', {
    durability: store,
    botInfo: { id: 123, username: 'HelperBot' },
    api: {
      callApi(method, params) {
        calls.push([method, params]);
        const result = read?.(method, params);
        if (result !== undefined) {
          return result;
        }
        return {
          from: { id: 123 },
          chat: { id: params.chat_id },
          text: params.text,
          message_id: params.message_id ?? 42,
          message_thread_id: 7,
          reply_to_message: params.reply_parameters ?? { message_id: 17 },
        };
      },
    },
  });
  return { bot, calls };
}

function update(name, tail) {
  return {
    update_id: 11,
    message: {
      chat: { id: -1001234567890, type: 'supergroup' },
      from: { id: 9 },
      message_id: 17,
      message_thread_id: 7,
      is_topic_message: true,
      text: name + tail,
      entities: [{ type: 'bot_command', offset: 0, length: name.length }],
    },
  };
}

for (const Type of [Bot, Telegraf]) {
  it(`replies to /limits once across redelivery and restart with ${Type.name}`, async () => {
    for (const lost of [false, true]) {
      const store = isolatedJournal();
      let reads = 0;
      const handlers = {
        authorized: () => true,
        receipts: [],
        limits() {
          reads++;
          return { summary: 'Available' };
        },
      };
      const command = update('/limits', '');
      const first = fixture(Type, store, () => {
        if (lost) {
          throw new Error('Lost response');
        }
      });
      await installCommands(first.bot, handlers);
      await first.bot.handleUpdate(command);
      const second = fixture(Type, store);
      await installCommands(second.bot, handlers);
      await second.bot.handleUpdate(command);
      await second.bot.recovery.reconcile();
      assert.equal(reads, 1);
      assert.equal(first.calls.length, 1);
      const [[method, params]] = first.calls;
      assert.equal(method, 'sendMessage');
      assert.equal(params.text, 'Available');
      assert.equal(params.chat_id, command.message.chat.id);
      assert.equal(params.message_thread_id, 7);
      assert.equal(params.reply_parameters.message_id, 17);
      assert.deepEqual(second.calls, []);
      assert.equal((await second.bot.recovery.health()).pending, lost ? 1 : 0);
    }
  });

  it(`keeps Hive Mind argument offsets with ${Type.name} dispatch`, async () => {
    const { bot, calls } = fixture(Type);
    const jobs = [];
    await installCommands(bot, {
      authorized: () => true,
      receipts: [],
      jobs: {
        enqueueOnce(key, msg, id, args) {
          jobs.push({ id, ...args });
          return { id };
        },
      },
    });
    const name = '/solve@helperBOT';
    const separator = '\u200b \u2060';
    const args = '—tool 🙂  --note “hi”';
    const command = update(name, separator + args);
    await bot.handleUpdate(command);
    await bot.handleUpdate(command);
    assert.deepEqual(jobs, [
      { id: '11', args, offset: (name + separator).length },
    ]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][1].reply_parameters.message_id, 17);
  });

  it(`routes Hive Mind solve shortcuts once with ${Type.name}`, async () => {
    for (const word of [
      'solve',
      'do',
      'continue',
      'codex',
      'claude',
      'opencode',
      'agent',
      'qwen',
      'gemini',
      'antigravity',
      'agy',
      'AGY',
    ]) {
      const { bot, calls } = fixture(Type);
      const jobs = [];
      await installCommands(bot, {
        authorized: () => true,
        receipts: [],
        jobs: {
          enqueueOnce(key, message, id, parsed) {
            jobs.push([message.text, parsed]);
            return { id };
          },
        },
      });
      const name = `/${word}@HelperBOT`;
      const tail = '\u200b —tool old "🙂 one"';
      const command = update(name, tail);
      await bot.handleUpdate(command);
      await bot.handleUpdate(command);
      assert.deepEqual(
        jobs,
        [[name + tail, { args: tail.slice(2), offset: name.length + 2 }]],
        word
      );
      assert.equal(calls.length, 1);
      assert.equal(calls[0][1].reply_parameters.message_id, 17);
    }
    for (const name of [
      '/DO@OtherBot',
      '/DO@HelperBOT@OtherBot',
      '/AGY',
      '/unknown',
    ]) {
      const { bot, calls } = fixture(Type);
      await installCommands(bot, {
        receipts: [],
        tools: ['local'],
        authorized: () => true,
        jobs: { enqueueOnce: () => assert.fail('Unexpected scheduling') },
      });
      await bot.handleUpdate(update(name, ' url'));
      assert.deepEqual(calls, []);
    }
  });

  it(`reconnects a Hive Mind job after both kinds of OOM with ${Type.name}`, async () => {
    const store = isolatedJournal();
    const first = fixture(Type, store);
    const jobs = [];
    await installCommands(first.bot, {
      authorized: () => true,
      receipts: [],
      jobs: {
        enqueueOnce(key) {
          jobs.push(key);
          return { id: 1 };
        },
      },
    });
    const command = update('/resume', ' 1');
    await first.bot.handleUpdate(command);
    const second = fixture(Type, store);
    const url = 'https://example.org/issues/1';
    const stages = [
      'Queued',
      'Cloning',
      'Running',
      'OOM · task survived',
      'Running',
      'OOM · session lost',
      'Recovered',
      'Recovered again',
      'Done',
    ];
    for (const [i, stage] of stages.entries()) {
      const worker = i < 6 ? first : second;
      const job = {
        updateKey: '11',
        revision: i + 1,
        report: stage,
        url,
        summary: 'Resume 1',
        done: stage === 'Done',
      };
      assert.equal(await reportJob(worker.bot, job), true);
      assert.equal(await reportJob(worker.bot, job), false);
    }
    assert.equal(
      await reportJob(first.bot, {
        updateKey: '11',
        revision: 12,
        report: 'Running',
      }),
      false
    );
    await second.bot.handleUpdate(command);
    assert.equal(jobs.length, 1);
    const [[open], ...edits] = [...first.calls, ...second.calls];
    assert.equal(open, 'sendMessage');
    assert.deepEqual(
      edits.map(([, p]) => p.text),
      stages.map((stage) => `${stage}\n${url}`)
    );
    for (const [method, params] of edits) {
      assert.equal(method, 'editMessageText');
      assert.equal(params.chat_id, -1001234567890);
      assert.equal(params.message_id, 42);
    }
    assert.equal((await second.bot.recovery.health()).pending, 0);
  });
}

for (const Type of [Bot, Telegraf]) {
  it(`gates Hive Mind invitations on the exact group owner with ${Type.name}`, async () => {
    for (const [message, member] of [
      [{}, {}],
      [{}, { status: 'creator' }],
      [{}, { status: 'creator', user: { id: 25 } }],
      [{}, { status: 'administrator', user: { id: 9 } }],
      [{ chat: { id: 9, type: 'private' } }],
      [{ sender_chat: { id: -12 } }],
      [{ from: { id: 9, is_bot: true } }],
      [{ forward_origin: { type: 'user' } }],
      [{ reply_to_message: { message_id: 12 } }],
    ]) {
      const { bot, calls } = fixture(Type);
      const command = update('/accept_invites', '');
      Object.assign(command.message, message);
      await installCommands(bot, {
        authorized: () => true,
        receipts: [],
        invitations: {
          member: () => member ?? assert.fail('ineligible sender'),
          acceptOnce: () => assert.fail('unauthorized effect'),
        },
      });
      await bot.handleUpdate(command);
      assert.equal(calls.length, 0);
      const [receipt] = (await bot.recovery.health()).receipts;
      assert.equal(receipt.disposition, 'unauthorized');
    }
  });

  it(`rechecks changed permissions after an invitation lookup failure with ${Type.name}`, async () => {
    const store = isolatedJournal();
    const first = fixture(Type, store);
    const reads = [];
    const options = {
      authorized: () => true,
      receipts: [],
      invitations: {
        member(ctx) {
          reads.push(ctx.from.id);
          if (reads.length === 1) {
            throw Object.assign(new Error('membership timeout'), {
              name: 'AbortError',
            });
          }
          return { status: 'member', user: ctx.from };
        },
        acceptOnce: () => assert.fail('revoked'),
      },
    };
    await installCommands(first.bot, options);
    first.bot.catch(() => {});
    await first.bot.handleUpdate(update('/accept_invites', ''));
    assert.deepEqual(reads, [9]);
    store.sleep(65000);
    const second = fixture(Type, store);
    await installCommands(second.bot, options);
    await second.bot.recovery.reconcile();
    assert.deepEqual(reads, [9, 9]);
    assert.equal(first.calls.length + second.calls.length, 0);
    assert.equal(
      (await second.bot.recovery.health()).receipts[0].disposition,
      'unauthorized'
    );
  });

  it(`reconciles a lost invitation receipt on restart with ${Type.name}`, async () => {
    const store = isolatedJournal();
    const first = fixture(Type, store);
    const accepted = [];
    const result = { summary: 'Accepted one reviewed invitation' };
    const options = {
      authorized: (ctx) => ctx.message.message_thread_id === 7,
      receipts: [],
      peerGroup: 'pool',
      invitations: {
        member: () => Promise.resolve({ status: 'creator', user: { id: 9 } }),
        acceptOnce(key) {
          accepted.push(key);
          throw Object.assign(new Error('lost response'), {
            code: 'ECONNRESET',
          });
        },
        lookup(key) {
          assert.deepEqual(accepted, [key]);
          return { value: result };
        },
      },
    };
    const command = update('/acceptinvites@HelperBot', '');
    await installCommands(first.bot, options);
    first.bot.catch(() => {});
    await first.bot.handleUpdate(command);
    assert.equal(accepted.length, 1);
    assert.equal(first.calls.length, 0);
    store.sleep(65000);
    const second = fixture(Type, store);
    await installCommands(second.bot, options);
    await second.bot.recovery.reconcile();
    await second.bot.handleUpdate(command);
    assert.equal(accepted.length, 1);
    assert.equal(second.calls.length, 1);
    const [[method, params]] = second.calls;
    assert.equal(method, 'sendMessage');
    assert.equal(params.text, result.summary);
    assert.equal(params.reply_parameters.message_id, 17);
    assert.equal(params.message_thread_id, 7);
    assert.equal((await second.bot.recovery.health()).pending, 0);
  });
}

for (const Type of [Bot, Telegraf]) {
  it(`denies incomplete authorization and indirect Hive Mind sender identities with ${Type.name}`, async () => {
    for (const [permission, override] of [
      ['false', {}],
      [{ pending: true }, {}],
      [true, { sender_chat: { id: -12 } }],
      [true, { from: { id: 9, is_bot: true } }],
      [true, { forward_origin: { type: 'user' } }],
      [true, { from: undefined }],
    ]) {
      const { bot, calls } = fixture(Type);
      const command = update('/solve', ' issue');
      Object.assign(command.message, override);
      const jobs = [];
      await installCommands(bot, {
        receipts: [],
        authorized: async () => permission,
        jobs: {
          enqueueOnce(key) {
            jobs.push(key);
            return { id: 1 };
          },
        },
      });
      await bot.handleUpdate(command);
      assert.equal(jobs.length, 0);
      assert.equal(calls.length, 0);
      assert.equal(
        (await bot.recovery.health()).receipts[0].disposition,
        'unauthorized'
      );
    }
  });

  it(`separates a Hive Mind callback replay from another click after restart with ${Type.name}`, async () => {
    const store = isolatedJournal(),
      keys = [];
    const options = {
      receipts: [],
      authorized: () => true,
      queue: {
        cancelOnce(key, id) {
          keys.push([key, id]);
          return { summary: 'cancelled' };
        },
      },
    };
    const click = (update_id, id) => ({
      update_id,
      callback_query: {
        id,
        from: { id: 9 },
        data: 'cancel:9',
        message: {
          ...update('/queue', '').message,
          from: { id: 123, is_bot: true },
        },
      },
    });
    const before = fixture(Type, store);
    await installCommands(before.bot, options);
    await before.bot.handleUpdate(click(11, 'one'));
    const after = fixture(Type, store);
    await installCommands(after.bot, options);
    await after.bot.handleUpdate(click(12, 'one'));
    await after.bot.handleUpdate(click(13, 'two'));
    assert.deepEqual(
      keys.map(([, id]) => id),
      ['9', '9']
    );
    assert.notEqual(keys[0][0], keys[1][0]);
    assert.deepEqual(
      after.calls.map(([, p]) => p.callback_query_id),
      ['two']
    );
  });

  it(`keeps adjacent Hive Mind jobs and suppresses an update with an already owned message in ${Type.name}`, async () => {
    const store = isolatedJournal(),
      jobs = [];
    const options = {
      receipts: [],
      authorized: () => true,
      jobs: {
        enqueueOnce(key, msg) {
          jobs.push(msg.message_id);
          return { id: msg.message_id };
        },
      },
    };
    const first = fixture(Type, store);
    await installCommands(first.bot, options);
    const command = update('/solve', ' same');
    await first.bot.handleUpdate(command);
    const second = fixture(Type, store);
    await installCommands(second.bot, options);
    await second.bot.handleUpdate({ ...command, update_id: 12 });
    await second.bot.handleUpdate({
      ...command,
      update_id: 13,
      message: { ...command.message, message_id: 18 },
    });
    assert.deepEqual(jobs, [17, 18]);
  });
}

for (const Type of [Bot, Telegraf]) {
  it(`rechecks incomplete membership and respects independent bot ownership with ${Type.name}`, async () => {
    const store = isolatedJournal();
    const reads = [],
      jobs = [];
    const peer = { id: 456, is_bot: true };
    const members = [
      { status: 'restricted', user: peer },
      { status: 'left', user: { id: 999, is_bot: true } },
      { status: 'restricted', is_member: true, user: peer },
      { status: 'restricted', is_member: false, user: peer },
    ];
    const config = {
      authorized: () => true,
      receipts: [],
      externalPeers: async () => [peer.id],
      jobs: {
        enqueueOnce(key, message) {
          jobs.push(message.text);
          return { id: 1 };
        },
      },
    };
    async function start() {
      const { bot } = fixture(Type, store, (method, params) => {
        if (method === 'getChatMember') {
          reads.push([params.chat_id, params.user_id]);
          return members.shift();
        }
      });
      bot.catch(() => {});
      await installCommands(bot, config);
      return bot;
    }
    const first = await start();
    await first.handleUpdate(update('/solve', ' first'));
    assert.equal((await first.recovery.health()).pending, 1);
    const second = await start();
    for (let i = 0; i < 2; i++) {
      store.sleep(60000);
      await second.recovery.reconcile();
    }
    assert.equal(
      (await second.recovery.health()).receipts[0].disposition,
      'filtered'
    );
    assert.equal(jobs.length, 0);
    const next = update('/solve', ' next');
    await second.handleUpdate({
      ...next,
      update_id: 12,
      message: { ...next.message, message_id: 18 },
    });
    const addressed = update('/solve@HelperBot', ' addressed');
    await second.handleUpdate({
      ...addressed,
      update_id: 13,
      message: { ...addressed.message, message_id: 19 },
    });
    assert.deepEqual(reads, Array(4).fill([-1001234567890, 456]));
    assert.deepEqual(jobs, ['/solve next', '/solve@HelperBot addressed']);
  });
}

function failedSend(fault) {
  const error = Object.assign(new Error('123:fixture'), {
    code: fault === 'body' ? 'ENOTFOUND' : fault,
  });
  if (fault === 'body') {
    return new Response(
      new globalThis.ReadableStream({
        start(controller) {
          controller.error(error);
        },
      })
    );
  }
  if (fault === 'proxy') {
    return new Response('Proxy Authentication Required', { status: 407 });
  }
  if (typeof fault === 'string') {
    throw error;
  }
  return Response.json(
    {
      ok: false,
      error_code: fault,
      description: fault === 420 ? 'FLOOD_WAIT_5' : 'request refused',
      ...(fault === 429 && { parameters: { retry_after: 5 } }),
    },
    { status: fault }
  );
}

async function exerciseLimits(Type, fault, reason) {
  const durability = isolatedJournal();
  const requests = [];
  const command = update('/limits', '');
  const handlers = {
    authorized: () => true,
    receipts: [],
    limits: () => ({ summary: 'Available' }),
  };
  async function start() {
    const bot = new Type('123:fixture', {
      durability,
      botInfo: { id: 123, username: 'HelperBot' },
      fetch(url, init) {
        requests.push([url.split('/').at(-1), init.redirect]);
        if (requests.length === 1) {
          return failedSend(fault);
        }
        return Response.json({
          ok: true,
          result: {
            from: { id: 123 },
            chat: command.message.chat,
            text: 'Available',
            message_id: 42,
            message_thread_id: 7,
            reply_to_message: command.message,
          },
        });
      },
    });
    await installCommands(bot, handlers);
    return bot;
  }
  const first = await start();
  await first.handleUpdate(command);
  const report = await first.recovery.health();
  assert.doesNotMatch(JSON.stringify(report), /123:fixture/);
  const [intent] = report.receipts[0].intents;
  assert.equal(intent.reason, reason, String(fault));
  const retry = ['transport', 'flood'].includes(reason);
  assert.equal(intent.status, retry ? 'pending' : reason);
  if (reason === 'flood') {
    assert.equal(intent.retryAfter, 5);
    assert.ok(intent.due >= 5000);
  }
  const next = await start();
  await next.handleUpdate(command);
  await next.recovery.reconcile();
  assert.equal(requests.length, 1);
  durability.sleep(60000);
  await next.recovery.reconcile();
  await next.recovery.reconcile();
  assert.equal(requests.length, retry ? 2 : 1, String(fault));
  const final = (await next.recovery.health()).receipts[0].intents[0];
  assert.equal(final.attempts, requests.length);
  assert.equal(final.status, retry ? 'accepted' : reason);
  for (const entry of requests) {
    assert.deepEqual(entry, ['sendMessage', 'error']);
  }
}

for (const Type of [Bot, Telegraf]) {
  it(`holds ambiguous /limits writes through restart and only retries safe failures in ${Type.name}`, async () => {
    for (const [fault, reason] of [
      ['body', 'uncertain'],
      ['proxy', 'uncertain'],
      ['ECONNRESET', 'uncertain'],
      [503, 'uncertain'],
      [409, 'conflict'],
      [420, 'flood'],
      [429, 'flood'],
      ['ENOTFOUND', 'transport'],
      ['ECONNREFUSED', 'transport'],
      ['ERR_TLS_CERT_ALTNAME_INVALID', 'transport'],
    ]) {
      await exerciseLimits(Type, fault, reason);
    }
  });
}
