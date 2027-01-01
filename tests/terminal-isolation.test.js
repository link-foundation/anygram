import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { terminalHarness } from '../experiments/terminal-harness.mjs';
import { isolatedJournal } from './fixtures/durability.js';

function input(update, id, text, chat = 7, topic) {
  return {
    update_id: update,
    message: {
      message_id: id,
      chat: { id: chat, type: 'supergroup' },
      from: { id: 8, username: 'owner' },
      message_thread_id: topic,
      is_topic_message: topic !== undefined,
      date: 1,
      text,
      entities: text.startsWith('/')
        ? [{ type: 'bot_command', offset: 0, length: text.length }]
        : [],
    },
  };
}

for (const mode of ['text', 'visual']) {
  it(`binds pinned ${mode} input and lifecycle to the original chat and topic`, async () => {
    const app = terminalHarness(mode);
    try {
      const receive = (update) => app.bot.handleUpdate(update);
      await receive(input(1, 10, '/start', 7, 33));
      const [pty] = app.terminals;
      assert.equal(app.calls.at(-1).params.message_thread_id, 33);
      assert.equal(Object.hasOwn(pty.options.env, 'BOT_TOKEN'), false);
      await receive(input(2, 11, 'wrong chat', 9, 33));
      await receive(input(3, 12, 'wrong topic', 7, 32));
      await receive(input(4, 13, '/stop', 7));
      await receive(input(5, 14, '/start', 9));
      await receive(input(6, 15, '/restart', 7, 34));
      await app.callback('terminal:1:interrupt');
      await receive(input(7, 16, 'same scope', 7, 33));
      assert.deepEqual(pty.writes, ['same scope\r']);
      assert.equal(pty.killed, 0);
      assert.equal(app.terminals.length, 1);
      await receive(input(8, 17, '/restart', 7, 33));
      assert.equal(pty.killed, 1);
      assert.equal(app.calls.at(-1).params.message_thread_id, 33);
      await receive(input(9, 18, 'after restart', 7, 33));
      assert.deepEqual(app.terminals[1].writes, ['after restart\r']);
    } finally {
      await app.signal('SIGTERM');
    }
  });

  it(`does not repeat pinned ${mode} input after redelivery or a crash at the PTY`, async () => {
    const durability = isolatedJournal();
    const writes = [];
    const attach = () => {
      const app = terminalHarness(mode, { botOptions: { durability } });
      app.bot.catch(() => {});
      app.userSessions.set(8, {
        chatId: 7,
        cleanup() {},
        terminal: {
          kill() {},
          write(bytes) {
            writes.push(bytes);
            if (bytes === '\x03') {
              throw new Error('Lost response after PTY input');
            }
          },
        },
      });
      return app;
    };
    const first = attach();
    await first.bot.handleUpdate(input(1, 10, 'same'));
    await first.bot.handleUpdate(input(2, 11, '^C'));
    await first.signal('SIGTERM');
    durability.sleep(60000);
    const next = attach();
    try {
      await next.bot.recovery.reconcile();
      await next.bot.handleUpdate(input(1, 10, 'same'));
      await next.bot.handleUpdate(input(3, 10, 'same'));
      await next.bot.handleUpdate(input(4, 12, 'same'));
      assert.deepEqual(writes, ['same\r', '\x03', 'same\r']);
      const { receipts } = await next.bot.recovery.health();
      assert.equal(receipts.find((r) => r.key === '2').status, 'uncertain');
      assert.equal(receipts.find((r) => r.key === '3').disposition, 'filtered');
    } finally {
      await next.signal('SIGTERM');
    }
  });
}
