import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { Bot, Telegraf } from '../src/index.js';
import { isolatedJournal } from './fixtures/durability.js';
import { installCommands, reportJob } from '../examples/hive-mind.mjs';

function fixture(Type, store = isolatedJournal()) {
  const calls = [];
  const bot = new Type('123:fixture', {
    durability: store,
    botInfo: { id: 123, username: 'HelperBot' },
    api: {
      callApi(method, params) {
        calls.push([method, params]);
        return {
          from: { id: 123 },
          chat: { id: params.chat_id },
          text: params.text,
          message_id: params.message_id ?? 42,
          message_thread_id: 7,
          reply_to_message: { message_id: 17 },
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
