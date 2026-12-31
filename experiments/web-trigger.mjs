// Test the published trigger manager without launching an authenticated profile.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { mountTelegramWeb } from '../src/web.js';
const root = process.argv[2];
for (const [name, hash] of Object.entries({
  'page-trigger-manager':
    '48e443dc3bbea0664475e34ba0e93fe66ebb4efa0bc1435114bbf49275609611',
  subscriptions:
    '4d0b0aa8900558fedd1905f12e2e1c8b144ec1b7761c94832b982a78a2d0e3f4',
})) {
  const data = await readFile(`${root}/${name}.js`);
  assert.equal(createHash('sha256').update(data).digest('hex'), hash);
}
const { createPageTriggerManager } = await import(
  `${root}/page-trigger-manager.js`
);
for (const client of ['a', 'k']) {
  const navigationManager = new EventEmitter();
  const page = new EventEmitter();
  const commander = createPageTriggerManager({
    navigationManager,
    log: { debug() {} },
  });
  commander.initialize({ page });
  const started = once(page, 'active');
  const close = mountTelegramWeb({ client, commander }, async (_, signal) => {
    page.emit('active', signal);
    await once(signal, 'abort');
  });
  navigationManager.emit('onPageReady', {
    url: `https://web.telegram.org/${client}/`,
  });
  const [signal] = await started;
  assert.equal(commander.isRunning(), true);
  navigationManager.emit('onBeforeNavigate');
  await close();
  await commander.destroy();
  assert.equal(signal.aborted, true);
  assert.deepEqual(navigationManager.eventNames(), []);
  assert.deepEqual(page.eventNames(), []);
}
