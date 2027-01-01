import { message } from './durable-fixtures.js';
import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  gramioOptions,
  Anygram,
  createAdapter,
  TelegramError,
  BotApi,
  webhookCallback,
  Bot,
} from '../src/index.js';
import { Mtproto } from '../src/mtproto.js';

const botPaths = [
  'native-bot',
  'grammy',
  'telegraf',
  'node-telegram-bot-api',
  'gramio',
  'wrappergram',
];
const paths = [
  ...botPaths,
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
        fetch: (url, options) =>
          Promise.resolve()
            .then(() => invoke(url.split('/').at(-1), JSON.parse(options.body)))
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
    gramio: () => ({ ...clients.wrappergram(), options: gramioOptions() }),
    wrappergram: () => ({
      api: new Proxy(
        {},
        { get: (_, method) => (params) => invoke(method, params) }
      ),
    }),
    grammy: () => ({
      api: {
        raw: new Proxy(
          {},
          { get: (_, method) => (params) => invoke(method, params) }
        ),
      },
    }),
    telegraf: () => ({ telegram: { callApi: invoke } }),
    'node-telegram-bot-api': () => ({ request: invoke }),
    tdl: () => ({ invoke, sendMessage: invoke, sendAlbum: invoke }),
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
    Api: {
      messages: Object.fromEntries(
        [
          'SendMessage',
          'SendMultiMedia',
          'EditMessage',
          'ForwardMessages',
          'DeleteMessages',
          'SendMedia',
        ].map((name) => [
          name,
          class {
            constructor(fields) {
              Object.assign(this, fields, {
                _: `messages.${name[0].toLowerCase()}${name.slice(1)}`,
              });
            }
          },
        ])
      ),
    },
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
  const album = (peer) => {
    const media = [
      { type: 'photo', media: 'a' },
      { type: 'photo', media: 'b' },
    ];
    if (adapter.protocol === 'bot') {
      return client.callBotApi('sendMediaGroup', { chat_id: peer, media });
    }
    if (kind === 'tdl') {
      return client.sendAlbum(peer, media);
    }
    return client.invoke('messages.sendMultiMedia', {
      peer,
      multi_media: media,
    });
  };
  return { client, send, album };
}

it('enforces the same persistent wait and peer isolation contract on all twelve backend paths', async () => {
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
    assert.equal(new Set(completed).size, 12);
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
    for (const name of botPaths) {
      let calls = 0;
      const durability = { account: name, directory };
      const { client } = route(
        name,
        () => message({ chat_id: 7, text: 'result' }, ++calls, 1),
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
      const bot = botPaths.includes(name);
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
          onUpdate: bot
            ? undefined
            : () => {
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
            value: confirmedMessage(name, params, bot),
          };
        },
      });
      await Promise.all([next.wake(), next.reconcile()]);
      next.stop();
      initial.stop();
      assert.equal((await next.health()).pending, 0, name);
      assert.deepEqual(times, [0], name);
      assert.equal(handlers, 1, name);
      covered.add(name);
    }
    assert.equal(covered.size, 12);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('splits long timers, keeps the full deadline after restart and admits concurrent calls in order', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'wait-contract-'));
  try {
    for (const name of paths) {
      let time = 0;
      const times = [],
        sleeps = [];
      const config = {
        directory,
        account: name,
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
          throw { code: 420, message: 'FLOOD_PREMIUM_WAIT_3000000' };
        }
        return { message_id: times.length };
      };
      const a = route(name, send, config);
      await assert.rejects(a.send(10));
      const b = route(name, send, config);
      await b.send(10);
      assert.deepEqual(sleeps, [2147483647, 852516353]);
      await Promise.all([a.send(10), b.send(10)]);
      assert.deepEqual(times, [0, 3000000000, 3000001000, 3000002000]);
      await a.album(10);
      await b.send(10);
      assert.deepEqual(times.slice(-2), [3000003000, 3000005000], name);
      assert.equal((await a.client.pacing.health()).messages, 7, name);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('shares native object and string admission and rejects unrelated MTProto evidence', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'raw-'));
  try {
    let now = 0;
    const times = [];
    const durability = {
      directory,
      account: 'raw',
      now: () => now,
      sleep(ms) {
        now += ms;
      },
    };
    const client = new Mtproto({ durability });
    client.enqueueCall = () => {
      times.push(now);
      return {
        updates: [
          {
            _: 'updateNewMessage',
            message: {
              id: 3,
              peer_id: { user_id: 99n },
              out: true,
              message: 'hi',
            },
          },
        ],
      };
    };
    const params = {
      peer: { _: 'inputPeerUser', user_id: 10n, access_hash: 17n },
      message: 'hi',
      random_id: 7n,
    };
    await client.call({ _: 'messages.sendMessage', ...params });
    await client.call('messages.sendMessage', params);
    assert.deepEqual(times, [0, 1000]);
    const app = route('mtproto', client.enqueueCall, {
      ...durability,
      onUpdate: (_, work) => work.intent('messages.sendMessage', params),
    }).client;
    await app.recovery.receive({
      _: 'updateNewMessage',
      message: { id: 1, peer_id: { user_id: 10n }, message: '/run' },
    });
    const state = await app.recovery.health();
    assert.equal(state.pending, 1);
    assert.equal(state.receipts[0].intents[0].status, 'uncertain');
    app.recovery.stop();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

function input(id, text) {
  return {
    update_id: id,
    message: {
      message_id: id,
      text,
      from: { id: 4 },
      chat: { id: 7 },
      entities: [{ type: 'bot_command', offset: 0, length: text.length }],
    },
  };
}
async function botContract(client) {
  const order = [];
  const app = () => {
    const bot = new Bot('1:contract', {
      api: client,
      botInfo: { id: 1, username: 'work_bot' },
      durability: false,
    });
    bot.use(async (ctx, next) => {
      order.push('enter');
      await next();
      order.push('exit');
    });
    bot.command('go', async (ctx) => {
      assert.equal(ctx.chat.id, 7);
      assert.equal(ctx.from.id, 4);
      order.push(ctx.message.text);
      await ctx.reply('<b>started</b>', {
        parse_mode: 'HTML',
        reply_parameters: { message_id: ctx.message.message_id },
        reply_markup: {
          inline_keyboard: [[{ text: 'Stop', callback_data: 'stop' }]],
        },
      });
    });
    return bot;
  };
  await app().start({ maxPolls: 1 });
  const response = await webhookCallback(app())(
    new globalThis.Request('http://localhost', {
      method: 'POST',
      body: JSON.stringify(input(2, '/go@work_bot')),
    })
  );
  assert.equal(response.status, 200);
  assert.deepEqual(order, [
    'enter',
    '/go',
    'exit',
    'enter',
    '/go@work_bot',
    'exit',
  ]);
  const raw = client.api;
  await raw.forwardMessage({ chat_id: 7, from_chat_id: 8, message_id: 2 });
  await raw.sendDocument({ chat_id: 7, document: 'file' });
  await raw.editMessageText({ chat_id: 7, message_id: 3, text: 'progress' });
  await raw.deleteMessage({ chat_id: 7, message_id: 3 });
  return [
    'getUpdates',
    'sendMessage',
    'sendMessage',
    'forwardMessage',
    'sendDocument',
    'editMessageText',
    'deleteMessage',
  ];
}
async function rpcContract(client) {
  const rpc = client.raw.messages;
  await rpc.sendMessage({
    peer: 7,
    message: 'started',
    random_id: 1n,
    reply_to: { reply_to_msg_id: 2 },
    entities: [{ offset: 0, length: 7 }],
    reply_markup: { rows: [] },
  });
  await rpc.forwardMessages({
    to_peer: 7,
    from_peer: 8,
    id: [2],
    random_id: [2n],
  });
  await rpc.sendMedia({ peer: 7, media: { id: 'file' }, random_id: 3n });
  await rpc.editMessage({ peer: 7, id: 3, message: 'progress' });
  await rpc.deleteMessages({ id: [3] });
  return [
    'sendMessage',
    'forwardMessages',
    'sendMedia',
    'editMessage',
    'deleteMessages',
  ].map((m) => `messages.${m}`);
}
async function tdContract(client) {
  const td = (m, p) => client.callTdlib(m, { chat_id: 7, ...p });
  const content = {
    _: 'inputMessageText',
    text: {
      _: 'formattedText',
      text: 'started',
      entities: [{ offset: 0, length: 7, type: { _: 'textEntityTypeBold' } }],
    },
  };
  await td('sendMessage', {
    reply_to: { _: 'inputMessageReplyToMessage', message_id: 2 },
    input_message_content: content,
    reply_markup: { _: 'replyMarkupInlineKeyboard', rows: [] },
  });
  await td('forwardMessages', { from_chat_id: 8, message_ids: [2] });
  await td('sendMessage', {
    input_message_content: {
      _: 'inputMessageDocument',
      document: { _: 'inputFileId', id: 2 },
    },
  });
  await td('editMessageText', {
    message_id: 3,
    input_message_content: content,
  });
  await td('deleteMessages', { message_ids: [3] });
  return [
    'sendMessage',
    'forwardMessages',
    'sendMessage',
    'editMessageText',
    'deleteMessages',
  ];
}
it('requires versioned operation coverage across twelve transports', async () => {
  const completed = [];
  for (const name of paths) {
    const calls = [];
    const remote = (method, p) => {
      calls.push([method._ ?? method, method._ ? method : p]);
      return method === 'getUpdates' ? [input(1, '/go')] : { message_id: 3 };
    };
    const { client, send, album } = route(name, remote, false);
    const [caps] = client.capabilities();
    const bot = botPaths.includes(name);
    const td = name === 'tdl';
    assert.equal(caps.version, 1);
    assert.equal(caps.operations.bot, bot);
    assert.equal(caps.operations.invoke, !bot && !td);
    assert.equal(caps.operations.tdlib, td);
    await assert.rejects(
      bot
        ? client.invoke('messages.sendMessage', {})
        : client.callBotApi('getUpdates'),
      {
        name: 'UnsupportedError',
        version: 1,
        operation: bot ? 'invoke' : 'bot',
        backend: name,
      }
    );
    const expected = await (bot ? botContract : td ? tdContract : rpcContract)(
      client
    );
    assert.deepEqual(
      calls.map(([method]) => method),
      expected,
      name
    );
    const payload = calls[bot ? 1 : 0][1];
    assert.ok(
      payload.reply_parameters ?? payload.reply_to ?? payload.replyTo,
      name
    );
    assert.ok(payload.reply_markup ?? payload.replyMarkup, name);
    assert.ok(
      payload.parse_mode ??
        payload.entities ??
        payload.input_message_content?.text?.entities,
      name
    );
    await album(7);
    await send(8);
    await send(9);
    assert.equal(calls.length, expected.length + 3, name);
    completed.push(name);
  }
  assert.equal(new Set(completed).size, 12);
  console.log('Anygram contracts completed on 12 transports');
});
it('correlates TDLib pending sends by old ID and chat after restart', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'td-send-'));
  let time = 0;
  const local = {
    id: -17,
    chat_id: 7,
    is_outgoing: true,
    sending_state: { _: 'messageSendingStatePending' },
  };
  const final = {
    id: 31,
    chat_id: 7,
    is_outgoing: true,
    content: { text: { text: 'ok' } },
  };
  let calls = 0;
  const setup = (confirm) =>
    route(
      'tdl',
      () => {
        calls++;
        return local;
      },
      {
        directory,
        account: 'td',
        now: () => time,
        onUpdate: (_, work) =>
          work.intent('sendMessage', {
            chat_id: 7,
            input_message_content: { text: { text: 'ok' } },
          }),
        reconcileWrite: () => ({ accepted: true, value: confirm }),
      }
    ).client.recovery;
  try {
    const first = setup();
    await first.receive({
      _: 'updateNewMessage',
      message: { id: 9, chat_id: 7, content: { text: { text: '/go' } } },
    });
    first.stop();
    for (const [old_message_id, message, pending] of [
      [-16, final, 1],
      [-17, { ...final, chat_id: 8 }, 1],
      [-17, final, 0],
    ]) {
      time += 61000;
      const next = setup({
        _: 'updateMessageSendSucceeded',
        old_message_id,
        message,
      });
      await next.wake();
      next.stop();
      assert.equal((await next.health()).pending, pending);
    }
    assert.equal(calls, 1);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

function confirmedMessage(name, params, bot) {
  if (bot) {
    return message(params, 19, 1);
  }
  if (name === 'tdl') {
    return {
      id: 19,
      chat_id: 10,
      is_outgoing: true,
      content: { text: { text: 'result' } },
    };
  }
  return {
    updates: [
      { _: 'updateMessageID', random_id: params.random_id, id: 19 },
      {
        _: 'updateNewMessage',
        message: {
          id: 19,
          out: true,
          peer_id: { user_id: 10 },
          message: 'result',
        },
      },
    ],
  };
}
