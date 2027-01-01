// Run one route per process so earlier SDK imports cannot inflate peak RSS.
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';
import { uploadServer } from '../tests/fixtures/bot-upload-server.js';
import { isolatedJournal } from '../tests/fixtures/durability.js';

const backends = [
  'native',
  'gramio',
  'wrappergram',
  'grammy',
  'telegraf',
  'node-telegram-bot-api',
];
const [, , backend, mode] = process.argv;
const wire = JSON.parse(await readFile('contracts/bot-wire.json', 'utf8'));
const sampleCount = 20;
const token = '12345:abcdefghijklmnopqrstuvwxyz_123456';

async function open(apiRoot, durability) {
  const clientOptions = {
    gramio: { api: { baseURL: `${apiRoot}/bot` } },
    wrappergram: { baseURL: `${apiRoot}/bot` },
    grammy: { client: { apiRoot } },
    telegraf: { telegram: { apiRoot } },
    'node-telegram-bot-api': { apiRoot, maxRetries: 0 },
  }[backend];
  if (mode === 'anygram') {
    const { createClient } = await import('../src/index.js');
    const native = backend === 'native';
    const client = await createClient({
      token,
      backend,
      durability,
      native,
      libraries: native ? [] : [backend],
      baseUrl: apiRoot,
      clientOptions,
    });
    return () => client.callBotApi('getMe');
  }
  const sdk = await import(backend);
  const bot = new (sdk.Bot ?? sdk.Telegraf ?? sdk.Telegram)(
    token,
    clientOptions
  );
  return () => (bot.api ?? bot.telegram).getMe();
}

async function run() {
  assert.ok(backends.includes(backend));
  assert.ok(['anygram', 'original'].includes(mode));
  const durability = isolatedJournal();
  const times = [];
  let flood = false;
  const server = await uploadServer({
    maxRequests: sampleCount + 3,
    envelope() {
      times.push(durability.now());
      return wire[flood ? 1 : 3];
    },
  });
  try {
    const getMe = await open(server.root, durability);
    const success = async () => {
      const start = performance.now();
      const result = await getMe();
      const elapsed = performance.now() - start;
      assert.equal(result.id, wire[3].result.id);
      assert.equal(result.username, wire[3].result.username);
      return elapsed;
    };
    await success();
    const samples = [];
    for (let i = 0; i < sampleCount; i++) {
      samples.push(await success());
    }
    samples.sort((a, b) => a - b);
    flood = true;
    await assert.rejects(getMe(), (error) => {
      if (process.env.ANYGRAM_TRACE_COMPARISON) {
        console.error(
          error.constructor.name,
          Object.keys(error),
          Object.keys(error.response ?? {}),
          Object.keys(error.error ?? {})
        );
      }
      const data = error.response ?? error.error ?? error;
      assert.equal(Number(data.error_code ?? data.errorCode ?? data.code), 429);
      assert.equal(
        data.parameters?.retry_after ??
          data.payload?.retry_after ??
          data.retryAfter,
        7
      );
      return true;
    });
    flood = false;
    // Standalone SDK callers own their retry schedule. Observe whether the
    // next independent request waits in Anygram without caller intervention.
    const next = await success();
    assert.equal(server.requests.length, sampleCount + 3);
    for (const request of server.requests) {
      assert.equal(request.url.split('/').at(-1), 'getMe');
    }
    const delay = times.at(-1) - times.at(-2);
    if (mode === 'anygram') {
      assert.ok(delay >= 7000, 'honor the fixture cooldown');
    }
    const percentile = (p) =>
      samples[Math.ceil(p * samples.length) - 1].toFixed(3);
    console.log(
      'measurement',
      backend,
      mode,
      percentile(0.5),
      percentile(0.95),
      process.resourceUsage().maxRSS,
      server.requests.length,
      delay,
      next.toFixed(3)
    );
  } finally {
    await server.close();
  }
}

if (backend) {
  await run();
} else {
  console.log('comparison getMe loopback', process.version, sampleCount);
  console.log(
    'fields backend mode p50Ms p95Ms peakKiB calls virtualWaitMs nextRequestMs'
  );
  for (const name of backends) {
    for (const route of name === 'native'
      ? ['anygram']
      : ['original', 'anygram']) {
      execFileSync(process.execPath, [process.argv[1], name, route], {
        stdio: 'inherit',
      });
    }
  }
}
