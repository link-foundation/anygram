import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Bot, BotApi } from '../src/index.js';
import { classify } from '../src/receipts.js';
import { isolatedJournal } from './fixtures/durability.js';

it('holds ambiguous Bot API writes even when the error body suggests retry', async () => {
  const rows = JSON.parse(await readFile('contracts/envelopes.json', 'utf8'));
  assert.equal(rows.length, 19);
  const outcomes = [];
  for (const [status, envelope] of rows) {
    const api = new BotApi({
      token: '123:fixture',
      durability: isolatedJournal(),
      fetch: async () =>
        new Response(
          typeof envelope === 'string' ? envelope : JSON.stringify(envelope),
          { status }
        ),
    });
    try {
      await api.callApi('sendMessage', { chat_id: 1, text: 'test' });
      outcomes.push(['accepted', 0]);
    } catch (error) {
      if (status === 502) {
        assert.equal(error.httpStatus, status);
        assert.equal(error.response.error_code, 429);
        const { scopes } = await api.pacing.health();
        assert.ok(scopes.some((scope) => scope.serverWaitMs === 7000));
      }
      outcomes.push([classify(error, true), (error.retryAfter ?? 0) * 1000]);
    }
  }
  assert.deepEqual(
    outcomes,
    rows.map((row) => row.slice(2))
  );
});

it('does not replay an ambiguous send after restart when its cooldown expires', async () => {
  const durability = isolatedJournal();
  let calls = 0;
  const options = {
    botInfo: { id: 123 },
    durability,
    fetch: async () => {
      calls++;
      return new Response(
        JSON.stringify({
          ok: false,
          error_code: 429,
          parameters: { retry_after: 7 },
        }),
        { status: 502 }
      );
    },
  };
  const bot = new Bot('123:fixture', options);
  bot.use((ctx) => ctx.delivery.reply('limits'));
  await bot.handleUpdate({
    update_id: 1,
    message: { message_id: 3, chat: { id: 5 }, text: '/limits' },
  });
  durability.sleep(8000);
  const restarted = new Bot('123:fixture', options);
  await restarted.recovery.reconcile();
  const { receipts } = await restarted.recovery.health();
  assert.equal(calls, 1);
  assert.equal(receipts[0].intents[0].status, 'uncertain');
});
