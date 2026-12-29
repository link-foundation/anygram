import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  Anygram,
  createAdapter,
  TelegramError,
  BotApi,
  Bot,
} from '../src/index.js';
import { Mtproto } from '../src/mtproto.js';

const paths = [
  'native-bot',
  'grammy',
  'telegraf',
  'node-telegram-bot-api',
  'native-mtproto',
  'mtproto',
  'gramjs',
  'teleproto',
  'mtcute',
  'tdl',
];
function route(name, invoke, durability) {
  const kind = name.replace('native-', '');
  const clients = {
    bot: () =>
      new BotApi({
        token: '1:contract',
        durability,
        fetch: () =>
          Promise.resolve()
            .then(invoke)
            .then(
              (result) => new Response(JSON.stringify({ ok: true, result })),
              (e) =>
                new Response(
                  JSON.stringify({
                    ok: false,
                    error_code: e.code,
                    description: e.message,
                    parameters: e.parameters,
                  })
                )
            ),
      }),
    grammy: () => ({ api: { raw: { sendMessage: invoke } } }),
    telegraf: () => ({ telegram: { callApi: invoke } }),
    'node-telegram-bot-api': () => ({ request: invoke }),
    tdl: () => ({ sendMessage: invoke }),
    mtproto: () => ({ call: invoke }),
    gramjs: () => ({ invoke }),
    teleproto: () => ({ invoke }),
    mtcute: () => ({ call: invoke }),
  };
  const sdk = clients[kind]();
  if (name === 'native-mtproto') {
    Object.assign(sdk, new Mtproto({ durability }), {
      call: Mtproto.prototype.call,
      enqueueCall: invoke,
    });
  }
  const adapter = createAdapter(name, sdk, {
    kind,
    Api: { messages: { SendMessage: class {} } },
  });
  const client = new Anygram({ adapters: [adapter], durability });
  const send = (peer, signal) => {
    if (adapter.protocol === 'bot') {
      return client.callBotApi(
        'sendMessage',
        { chat_id: peer, text: 'result' },
        { signal }
      );
    }
    if (kind === 'tdl') {
      return client.sendMessage(peer, 'result', { signal });
    }
    return client.invoke(
      'messages.sendMessage',
      { peer, message: 'result', random_id: 7n },
      { signal }
    );
  };
  return { client, send };
}

it('enforces the same persistent wait and peer isolation contract on all ten backend paths', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'admission-'));
  const completed = [];
  try {
    for (const name of paths) {
      let time = 0;
      const times = [];
      const controller = new globalThis.AbortController();
      const config = {
        directory,
        account: name,
        now: () => time,
        sleep: (ms, signal) => {
          if (signal && !controller.signal.aborted) {
            controller.abort();
            return;
          }
          time += ms;
        },
      };
      const remote = () => {
        times.push(time);
        if (times.length === 1 || times.length === 3) {
          throw {
            code: 429,
            message: 'Too Many Requests: retry after 8',
            parameters: { retry_after: 8 },
          };
        }
        return { id: 7, message_id: 7 };
      };
      const first = route(name, remote, config);
      await assert.rejects(first.send(10), (e) => e.retryAfter === 8, name);
      await assert.rejects(first.send(10, controller.signal));
      const second = route(name, remote, config);
      await second.send(11);
      await assert.rejects(second.send(10), (e) => e.retryAfter === 8, name);
      await first.send(10);
      assert.deepEqual(times, [0, 0, 8000, 16000], name);
      const report = await second.client.pacing.health();
      assert.equal(report.remote429, 2, name);
      assert.equal(report.requests, 4, name);
      completed.push(name);
    }
    assert.equal(new Set(completed).size, 10);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('replays issue 3 without live traffic and cancels queued calls without consuming a slot', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'flood-'));
  let now = 0;
  const times = [];
  const controller = new globalThis.AbortController();
  const adapter = {
    name: 'mock',
    protocol: 'bot',
    supports: () => true,
    bot() {
      times.push(now);
      if (times.length === 1) {
        throw {
          ok: false,
          error_code: 429,
          description: 'Too Many Requests',
          parameters: { retry_after: 8 },
        };
      }
      return 'ok';
    },
  };
  const client = new Anygram({
    adapters: [adapter],
    durability: {
      directory,
      now: () => now,
      sleep: (ms, signal) => {
        if (signal) {
          controller.abort();
        } else {
          now += ms;
        }
      },
    },
  });
  try {
    await assert.rejects(client.callBotApi('getMe'), (e) => e.retryAfter === 8);
    await assert.rejects(
      client.callBotApi('getMe', {}, { signal: controller.signal })
    );
    await client.callBotApi('getMe');
    await client.callBotApi('sendMediaGroup', { chat_id: -1, media: [{}, {}] });
    await client.callBotApi('editMessageText', { chat_id: -1 });
    assert.deepEqual(times, [0, 8000, 8000, 10000]);
    const health = await client.pacing.health();
    assert.equal(health.messages, 3);
    assert.equal(health.queued, 0);
    assert.equal(health.skipped, 1);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('normalizes SDK and TDLib refusal envelopes in seconds', () => {
  for (const error of [
    {
      response: {
        body: {
          ok: false,
          error_code: 429,
          description: 'slow down',
          parameters: { retry_after: 8 },
        },
      },
    },
    {
      response: {
        ok: false,
        error_code: 429,
        description: 'Too Many Requests: retry after 8',
      },
    },
    { code: 429, message: 'Too Many Requests: retry after 8' },
    { code: 420, error_message: 'FLOOD_PREMIUM_WAIT_8' },
    { errorMessage: 'SLOWMODE_WAIT_8' },
    { message: 'FLOOD_WAIT_8' },
    { seconds: 8 },
  ]) {
    assert.equal(TelegramError.from(error).retryAfter, 8);
  }
});

it('verifies required Bot API writes on each selected adapter without inline shortcuts', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bot-adapters-'));
  try {
    for (const name of paths.slice(0, 4)) {
      let calls = 0;
      const durability = { account: name, directory };
      const { client } = route(
        name,
        () => ({ message_id: ++calls }),
        durability
      );
      const bot = new Bot('1:contract', {
        durability,
        api: client,
        client: { canUseWebhookReply: () => true },
      });
      bot.use((ctx) => ctx.reply('result'));
      await bot.handleUpdate(
        {
          update_id: 1,
          message: { message_id: 1, chat: { id: 7 }, text: '/start' },
        },
        { send: () => assert.fail('inline') }
      );
      const report = await bot.recovery.health();
      assert.equal(report.pending, 0, name);
      assert.equal(calls, 1);
      assert.deepEqual(report.receipts[0].intents[0].receipt.ids, ['1']);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('holds lost confirmations across workers and recovers once on every transport', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'lost-receipt-'));
  try {
    const covered = new Set();
    for (const name of paths) {
      let time = 0,
        handlers = 0;
      const times = [];
      const bot = paths.indexOf(name) < 4;
      const config = {
        directory,
        account: name,
        now: () => time,
        sleep: (ms) => {
          time += ms;
        },
      };
      const remote = () => {
        times.push(time);
        throw new Error('lost response');
      };
      const setup = (settings) => {
        const { client, send } = route(name, remote, {
          ...settings,
          onUpdate: () => {
            handlers++;
            return send(10);
          },
        });
        if (bot) {
          const app = new Bot('1:contract', {
            durability: settings,
            api: client,
          });
          app.use((ctx) => {
            handlers++;
            ctx.delivery.reply('result');
          });
          return app.recovery;
        }

        return client.recovery;
      };
      const update = bot
        ? {
            update_id: 1,
            message: { chat: { id: 10 }, text: '/go', message_id: 7 },
          }
        : {
            _: 'updateNewMessage',
            message: {
              id: 7,
              peer_id: { _: 'peerUser', user_id: 10n },
              message: '/go',
            },
          };
      const initial = setup(config);
      await initial.capture([update, update]);
      await initial.reconcile().catch(() => {});
      const state = await initial.health();
      assert.equal(state.pending, 1, name);
      assert.equal(state.receipts[0].intents[0].status, 'uncertain', name);
      time = 100000;
      const next = setup({
        ...config,
        reconcileWrite: ({ params }) => {
          if (!bot && name !== 'tdl') {
            assert.equal(params.random_id, 7n);
          }
          return {
            accepted: true,
            value: bot ? { message_id: 19 } : { id: 19 },
          };
        },
      });
      await Promise.all([next.reconcile(), next.reconcile()]);
      assert.equal((await next.health()).pending, 0, name);
      assert.deepEqual(times, [0], name);
      assert.equal(handlers, 1, name);
      covered.add(name);
    }
    assert.equal(covered.size, 10);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('splits long timers, keeps the full deadline after restart and admits concurrent calls in order', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'wait-contract-'));
  try {
    let time = 0;
    const times = [],
      sleeps = [];
    const config = {
      directory,
      account: 'shared',
      now: () => time,
      sleep: (ms) => {
        sleeps.push(ms);
        const target = time + ms;
        return new Promise((resolve) =>
          globalThis.setTimeout(() => {
            time = Math.max(time, target);
            resolve();
          }, 0)
        );
      },
    };
    const send = () => {
      times.push(time);
      if (times.length === 1) {
        throw { code: 420, error_message: 'FLOOD_PREMIUM_WAIT_3000000' };
      }
      return { message_id: times.length };
    };
    const a = route('grammy', send, config);
    await assert.rejects(a.send(10));
    const b = route('grammy', send, config);
    await b.send(10);
    assert.deepEqual(sleeps, [2147483647, 852516353]);
    await Promise.all([a.send(10), b.send(10)]);
    assert.deepEqual(times, [0, 3000000000, 3000001000, 3000002000]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
