import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { runHelper } from '../src/cli/web.js';
const path = fileURLToPath(
  new globalThis.URL('./web-helper.mjs', import.meta.url)
);
const signal = new globalThis.AbortController().signal;
for (const client of ['a', 'k']) {
  const run = (key) =>
    runHelper(
      path,
      {
        key,
        client,
        account: '1',
        peer: '-100',
        message: '7',
        text: '🙂',
        operation: 'edit',
        write: true,
      },
      signal
    );
  assert.deepEqual(await run('ok'), {
    key: 'ok',
    state: 'verified',
    message: '7',
  });
  assert.deepEqual(await run('pending'), {
    key: 'pending',
    state: 'uncertain',
  });
  await assert.rejects(run('wrong'));
}
