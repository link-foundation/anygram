import { createClient } from '../src/factory.js';
import {
  botBackends,
  botOptions,
  botRequestFields,
} from './fixtures/bot-client.js';
import { uploadServer } from './fixtures/bot-upload-server.js';
import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCommand } from '../src/cli/execute.js';

it('checks native bot lookup and write receipts without retrying ambiguous calls', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'anygram-cli-write-'));
  try {
    await chmod(dir, 0o700);
    await writeFile(
      join(dir, 'work.lino'),
      'anygram\n  account work\n  role bot\n  backend native\n',
      { mode: 0o600 }
    );
    const wire = JSON.parse(await readFile('contracts/bot-wire.json', 'utf8'));
    const good = wire[0].result;
    const reply = { ...good, message_id: 8, reply_to_message: good };
    const doc = { file_id: 'id', file_unique_id: 'unique' };
    const upload = { message_id: 9, chat: good.chat, document: doc };
    const calls = [];
    const run = (args, result) => {
      const respond = (...params) => {
        calls.push(params);
        return result;
      };
      return runCommand(
        [
          ...args,
          '--account',
          'work',
          '--chat',
          String(good.chat.id),
          '--write',
        ],
        {
          env: { ANYGRAM_HOME: dir, ANYGRAM_WORK_TOKEN: '1:fixture' },
          create: () => ({
            sendMessage: respond,
            editMessage: respond,
            sendFile: respond,
            callBotApi: respond,
            deleteMessages: respond,
          }),
        }
      );
    };
    const text = ['--text', good.text];
    const target = ['--message', '7'];
    const wrong = [
      wire[2].result,
      wire[4].result,
      { ...good, message_thread_id: 1 },
    ];
    const rows = [
      [['lookup'], good.chat, [wire[2].result.chat, {}, true]],
      [['send', ...text], good, [...wrong, reply, { ...good, message_id: 0 }]],
      [
        ['reply', ...text, ...target],
        reply,
        [
          good,
          { ...reply, message_id: 7 },
          { ...reply, reply_to_message: wire[2].result },
          { ...reply, external_reply: good },
          { ...reply, reply_to_message: { ...good, message_id: 3 } },
        ],
      ],
      [['edit', ...text, ...target], good, [...wrong, true, reply]],
      [
        ['upload', '--file', 'fixture'],
        upload,
        [good, { ...upload, document: {} }, { ...upload, chat: { id: 1 } }],
      ],
      [['delete', ...target, '--confirm'], true, [false, 1, good]],
    ];
    for (const [args, expected, invalid] of rows) {
      assert.deepEqual((await run(args, expected)).value, expected);
      for (const result of [...invalid, null]) {
        const before = calls.length;
        await assert.rejects(run(args, result), { type: 'INVALID_RESPONSE' });
        assert.equal(calls.length, before + 1);
      }
    }
    assert.deepEqual(calls.at(-1).slice(0, 2), [
      'deleteMessage',
      { chat_id: String(good.chat.id), message_id: 7 },
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

for (const backend of botBackends.filter((name) => name !== 'native')) {
  it(`pins CLI identity, delivery and streamed bot reads to ${backend}`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'anygram-cli-sdk-'));
    const wire = JSON.parse(await readFile('contracts/bot-wire.json', 'utf8'));
    const sent = wire[0].result;
    const batch = [{ update_id: 17, message: sent }];
    const server = await uploadServer({
      maxRequests: 4,
      result: ({ url }) =>
        ({ getMe: wire[3].result, sendMessage: sent, getUpdates: batch })[
          url.split('/').at(-1)
        ],
    });
    try {
      await chmod(dir, 0o700);
      const file = join(dir, 'work.lino');
      const profile = `anygram\n  account work\n  backend ${backend}\n  identity 1\n  role bot\n`;
      await writeFile(file, profile, { mode: 0o600 });
      const env = {
        ANYGRAM_HOME: dir,
        ANYGRAM_WORK_TOKEN: '12345:abcdefghijklmnopqrstuvwxyz_123456',
      };
      const output = [];
      let count = 0;
      const create = (options) => {
        count++;
        assert.equal(options.native, false);
        assert.equal(options.backend, backend);
        assert.equal(options.durability.backend, backend);
        assert.deepEqual(options.libraries, [backend]);
        return createClient({
          ...options,
          clientOptions: botOptions(backend, server.root),
          timeout: 3000,
        });
      };
      const route = ['--backend', backend];
      const run = (...args) =>
        runCommand([...args, '--account', 'work'], {
          env,
          create,
          emit: (row) => output.push(row),
        });
      const caps = (await run('capabilities', ...route)).value;
      assert.deepEqual(caps.commands.send, ['bot', 'write', 'chat', 'text']);
      assert.equal(caps.commands.history, undefined);
      assert.equal(caps.commands.inspect, undefined);
      const send = [
        'send',
        '--chat',
        String(sent.chat.id),
        '--text',
        sent.text,
      ];
      await assert.rejects(run(...send, '--write'));
      await assert.rejects(run(...send, '--write', '--backend', 'native'));
      await assert.rejects(run('history', '--chat', '1', ...route));
      assert.equal(
        (await run(...send, '--dry-run', ...route)).value.backend,
        backend
      );
      assert.equal(count, 0);
      assert.deepEqual((await run(...send, '--write', ...route)).value, sent);
      await run('listen', '--once', '--stream', '--format', 'json', ...route);
      assert.equal(count, 2);
      assert.deepEqual(
        output.map((row) => JSON.parse(row)),
        batch
      );
      assert.deepEqual(
        server.requests.map(({ url }) => url.split('/').at(-1)),
        ['getMe', 'sendMessage', 'getMe', 'getUpdates']
      );
      const fields = { chat_id: String(sent.chat.id), text: sent.text };
      assert.deepEqual(botRequestFields(server.requests[1], fields), fields);
      await writeFile(file, profile.replace('role bot', 'role user'));
      await assert.rejects(run('whoami', ...route), TypeError);
      assert.equal(count, 2);
    } finally {
      await server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
}
