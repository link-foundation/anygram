// Bounded offline CI probe. Inject disk failure at the same commit boundary used by workers.
import fs from 'node:fs';
import { mixedLoad } from './hive-load.mjs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { Bot, FileJournal, WorkerJournal, InputFile } from '../src/index.js';
import { digest } from '../src/journal.js';

const directory = fs.mkdtempSync(join(tmpdir(), 'journal-load-'));
const store = new WorkerJournal(directory);
const old = new FileJournal(directory);
const heartbeat = [];
let last = performance.now();
const timer = globalThis.setInterval(() => {
  const now = performance.now();
  heartbeat.push(now - last);
  last = now;
}, 5);
async function pressure() {
  for (let n = 0; n < 8; n++) {
    await store.transaction('load', (draft) => {
      draft.payload = String(n).repeat(1024 * 1024);
    });
  }
}
async function probe(onUpload) {
  let pollMs;
  const bot = new Bot('1:offline', {
    durability: { directory },
    botInfo: { id: 1 },
    api: {
      async callApi(method, p) {
        if (method === 'getUpdates') {
          pollMs = performance.now() - start;
          return [
            {
              update_id: 1,
              message: { message_id: 5, chat: { id: 7 }, text: '/upload' },
            },
          ];
        }
        assert.equal(method, 'sendDocument');
        assert.equal(p.document.fileData.length, 1024 * 1024);
        await onUpload();
        return {
          message_id: 9,
          chat: { id: 7 },
          from: { id: 1 },
          document: { file_id: 'saved' },
        };
      },
    },
  });
  bot.use((ctx) =>
    ctx.delivery.intent('sendDocument', {
      chat_id: 7,
      document: new InputFile(Buffer.alloc(1024 * 1024), 'upload'),
    })
  );
  const start = performance.now();
  await bot.start({ maxPolls: 1, timeout: 1 });
  const replyMs = performance.now() - start;
  assert.equal((await bot.recovery.health()).pending, 0);
  assert.ok(pollMs >= 0 && replyMs >= pollMs);
  return { pollMs, replyMs };
}
async function faults() {
  old.transaction('migration', (s) => {
    s.version = 1;
    s.offset = 19;
  });
  const root = join(directory, digest('migration'));
  const parent = join(root, '1');
  fs.mkdirSync(join(parent, 'interrupted'));
  fs.writeFileSync(join(parent, 'interrupted', 'state'), '{');
  const cancel = new globalThis.AbortController();
  await assert.rejects(
    store.transaction(
      'migration',
      (s) => {
        s.offset = 0;
        cancel.abort();
      },
      { signal: cancel.signal }
    )
  );
  const original = fs.writeFileSync;
  try {
    fs.writeFileSync = () => {
      throw Object.assign(new Error('full'), { code: 'ENOSPC' });
    };
    syncBuiltinESMExports();
    assert.throws(
      () =>
        old.transaction('migration', (s) => {
          s.offset = 0;
        }),
      { code: 'ENOSPC' }
    );
  } finally {
    fs.writeFileSync = original;
    syncBuiltinESMExports();
  }
  let conflict = true;
  await store.transaction('migration', (s) => {
    if (conflict) {
      conflict = false;
      old.transaction('migration', (other) => {
        other.offset++;
      });
    }
    s.version = 2;
  });
  const next = new WorkerJournal(directory);
  assert.equal(await next.transaction('migration', (s) => s.offset), 20);
  const latest = join(root, fs.readdirSync(root)[0], 'state');
  fs.writeFileSync(latest, '{"private-secret"');
  await assert.rejects(
    next.transaction('migration', () => {}),
    { code: 'CORRUPT' }
  );
  assert.equal(fs.readFileSync(latest, 'utf8'), '{"private-secret"');
}
// Only the worker may perform synchronous disk operations during live work.
// Restore the bindings before the deliberately synchronous legacy fault tests.
async function guardedLoad() {
  const originals = new Map();
  const violations = new Set();
  for (const [key, fn] of Object.entries(fs)) {
    if (key.endsWith('Sync') && typeof fn === 'function') {
      originals.set(key, fn);
      fs[key] = () => {
        violations.add(key);
        throw new Error('Synchronous disk operation on the delivery thread');
      };
    }
  }
  syncBuiltinESMExports();
  try {
    const result = await mixedLoad(directory, pressure, probe);
    assert.deepEqual([...violations], []);
    return result;
  } finally {
    for (const [key, fn] of originals) {
      fs[key] = fn;
    }
    syncBuiltinESMExports();
  }
}

try {
  const latency = await guardedLoad();
  assert.ok(heartbeat.length > 0);
  console.log({
    ...latency,
    heartbeatMaxMs: Math.max(...heartbeat),
    ticks: heartbeat.length,
  });
  await faults();
} finally {
  globalThis.clearInterval(timer);
  fs.rmSync(directory, { recursive: true, force: true });
}
