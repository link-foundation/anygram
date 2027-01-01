import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { smoke } from '../experiments/bot-smoke.mjs';

const config = {
  ANYGRAM_SMOKE_ID: '123',
  ANYGRAM_SMOKE_TOKEN: `123:${'x'.repeat(35)}`,
};
const identity = { id: 123, is_bot: true };
const idle = {
  url: '',
  pending_update_count: 0,
  has_custom_certificate: false,
};

it('refuses to contact Telegram with a missing, mismatched or malformed smoke credential', async () => {
  let calls = 0;
  for (const options of [
    {},
    { ...config, ANYGRAM_SMOKE_ID: '12' },
    { ...config, ANYGRAM_SMOKE_ID: '0123' },
    {
      ...config,
      ANYGRAM_SMOKE_TOKEN: `${config.ANYGRAM_SMOKE_TOKEN}/sendMessage`,
    },
  ]) {
    assert.equal(await smoke(options, () => calls++), 'failed configuration');
  }
  assert.equal(calls, 0);
});

it('restricts the smoke probe to three bounded reads of a dedicated idle bot', async () => {
  for (const [results, expected] of [
    [
      [identity, idle, [{ command: 'start', description: 'private' }]],
      'passed getMe getWebhookInfo getMyCommands',
    ],
    [[{ ...identity, id: 124 }], 'failed identity'],
    [[{ ...identity, is_bot: false }], 'failed getMe'],
    [[identity, { ...idle, pending_update_count: 1 }], 'failed isolation'],
    [
      [identity, { ...idle, url: 'https://private.invalid' }],
      'failed isolation',
    ],
    [[identity, { ...idle, has_custom_certificate: true }], 'failed isolation'],
    [[identity, {}], 'failed getWebhookInfo'],
    [[identity, idle, [{}]], 'failed getMyCommands'],
    [
      [identity, idle, new Error(config.ANYGRAM_SMOKE_TOKEN)],
      'failed getMyCommands',
    ],
    [
      [identity, idle, [{ command: 'start', description: 'x'.repeat(65536) }]],
      'failed getMyCommands',
    ],
  ]) {
    const requests = [];
    const result = await smoke(config, async (url, options) => {
      const reply = results[requests.length];
      requests.push([url, options.redirect, options.method, !!options.signal]);
      if (reply instanceof Error) {
        throw reply;
      }
      return Response.json({ ok: true, result: reply });
    });
    assert.equal(result, expected);
    assert.deepEqual(
      requests,
      ['getMe', 'getWebhookInfo', 'getMyCommands']
        .slice(0, results.length)
        .map((method) => [
          `https://api.telegram.org/bot${config.ANYGRAM_SMOKE_TOKEN}/${method}`,
          'error',
          'POST',
          true,
        ])
    );
  }
});
