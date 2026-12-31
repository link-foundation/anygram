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
