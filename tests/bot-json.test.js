import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { BotApi, webhookCallback } from '../src/index.js';

const wire = String.raw`{"update_id":42,"chat_id":-1001234567890,"ext":[9007199254740993,-9223372036854775808,9007199254740991,1.5,2e3],"text":"\"9007199254740993"}`;
const expected = {
  update_id: 42,
  chat_id: -1001234567890,
  ext: [
    '9007199254740993',
    '-9223372036854775808',
    9007199254740991,
    1.5,
    2000,
  ],
  text: '"9007199254740993',
};
function invalid(text) {
  const bytes = new globalThis.TextEncoder().encode(text);
  bytes[bytes.indexOf(33)] = 255;
  return bytes;
}
function api(body) {
  return new BotApi({
    token: '1:fixture',
    durability: false,
    fetch: async () => new Response(body),
  });
}
it('preserves unquoted 64-bit extensions in successful Bot API responses', async () => {
  assert.deepEqual(
    await api(
      `{"ok":true,"result":{"id":1,"is_bot":true,"data":${wire}}}`
    ).methods.getMe(),
    { id: 1, is_bot: true, data: expected }
  );
});
it('refuses malformed UTF-8 before accepting a successful result', async () => {
  await assert.rejects(
    api(
      invalid('{"ok":true,"result":{"id":1,"is_bot":true,"note":"!"}}')
    ).methods.getMe(),
    { type: 'INVALID_RESPONSE' }
  );
});
it('keeps invalid JSON invalid when a long integer looks like an object key', async () => {
  await assert.rejects(
    api(
      '{"ok":true,"result":{"id":1,"is_bot":true,9007199254740993:1}}'
    ).methods.getMe(),
    { type: 'INVALID_RESPONSE' }
  );
});
function request(body) {
  return new globalThis.Request('https://example.invalid/webhook', {
    body,
    method: 'POST',
  });
}
for (const adapter of ['native', 'bun', 'http', 'aws-lambda-async']) {
  it(`preserves unknown integers in ${adapter} webhook updates`, async () => {
    const seen = [];
    const bot = {
      handleUpdate(update) {
        seen.push(update);
      },
    };
    if (adapter === 'native') {
      await webhookCallback(bot, {})(request(wire));
    } else if (adapter === 'http') {
      const stream = Object.assign(Readable.from([wire]), { headers: {} });
      await webhookCallback(bot, adapter)(stream, { end() {} });
    } else if (adapter === 'bun') {
      await webhookCallback(bot, adapter)(request(wire));
    } else {
      await webhookCallback(bot, adapter)({ headers: {}, body: wire });
    }
    assert.deepEqual(seen, [expected]);
  });
}
it('refuses broken webhook bytes and rounded numbers from middleware', async () => {
  let calls = 0;
  const bot = {
    handleUpdate() {
      calls++;
    },
  };
  const res = await webhookCallback(
    bot,
    {}
  )(request(invalid('{"update_id":1,"text":"!"}')));
  assert.equal(res.status, 400);
  await assert.rejects(
    webhookCallback(bot, 'callback')({ update_id: 1, id: 2 ** 60 }, () => {})
  );
  assert.equal(calls, 0);
});
it('rejects duplicate update identifiers before dispatch', async () => {
  let calls = 0;
  const handler = webhookCallback(
    {
      handleUpdate() {
        calls++;
      },
    },
    {}
  );
  const res = await handler(request('{"update_id":42,"update_id":43}'));
  assert.equal(res.status, 400);
  assert.equal(calls, 0);
});
