// Copied to an isolated consumer and run once per install. Resolve only its
// installed package, even when the checkout and release share a version.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as sdk from '@link-foundation/anygram';

const step = Number(process.argv[2]);
const runtime = process.argv[3];
assert.ok(['node', 'bun', 'deno'].includes(runtime));
const baseline = `baseline-${runtime}.json`;
const name = '@link-foundation/anygram';
const read = async (file) => JSON.parse(await readFile(file, 'utf8'));
const manifest = await read(join('node_modules', name, 'package.json'));
assert.equal(manifest.name, name);
assert.equal(typeof sdk.snapshotJournal === 'function', step === 2);
assert.equal(Boolean(manifest.bin?.anygram), step === 2);
if (step !== 2) {
  assert.equal(manifest.version, '0.6.1');
}

if (step === 1) {
  const keys = {};
  for (const path of Object.keys(manifest.exports)) {
    keys[path] = Object.keys(await import(name + path.slice(1)));
  }
  await writeFile(baseline, JSON.stringify(keys));
} else {
  for (const [path, keys] of Object.entries(await read(baseline))) {
    const current = await import(name + path.slice(1));
    for (const key of keys) {
      assert.ok(Object.hasOwn(current, key), `${path} ${key}`);
    }
  }
}

const handled = [];
const replies = [];
let now = step * 10000;
const bot = new sdk.Bot('123:fixture', {
  botInfo: { id: 123 },
  durability: {
    directory: join(process.cwd(), runtime),
    now: () => now,
    sleep: (ms) => {
      now += ms;
    },
  },
  api: {
    callApi(method, params) {
      assert.equal(method, 'sendMessage');
      const target = params.reply_parameters.message_id;
      replies.push(target);
      return {
        message_id: 100 + target,
        chat: { id: params.chat_id },
        from: { id: 123 },
        reply_to_message: params.reply_parameters,
        text: params.text,
      };
    },
  },
});
bot.use((ctx) => {
  handled.push(ctx.msg.message_id);
  ctx.delivery.reply('Received 🙂');
});
for (let id = 1; id <= step; id++) {
  await bot.handleUpdate({
    update_id: 1000 + id,
    message: {
      message_id: id,
      chat: { id: 7 },
      from: { id: 88 },
      text: '/queue',
      date: 1,
    },
  });
}
assert.deepEqual(handled, [step]);
assert.deepEqual(replies, [step]);
assert.equal((await bot.recovery.health()).pending, 0);
