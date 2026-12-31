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

async function inspectFixture(browser, client, locale, mobile) {
  const context = await browser.newContext({
    locale,
    viewport: mobile
      ? { width: 390, height: 800 }
      : { width: 1280, height: 768 },
    serviceWorkers: 'block',
    offline: true,
  });
  const url = `https://web.telegram.org/${client}/`;
  const marker =
    client === 'a'
      ? 'data-testid="message" data-message-id="42"'
      : 'class="bubble" data-mid="4294967338"';
  const text = locale === 'en' ? 'Hello' : 'Привет';
  const navigationManager = new EventEmitter();
  const commander = createPageTriggerManager({
    navigationManager,
    log: { debug() {} },
  });
  const page = await context.newPage();
  commander.initialize({ page });
  const account = '11';
  const profile = 'offline';
  const build = 'fixture';
  const peer = '-100123';
  const request = {
    account,
    client,
    peer,
    message: '42',
    operation: 'inspect',
    key: `${client}-${locale}-${mobile}`,
  };
  const driver = {
    inspect: () => ({
      account,
      profile,
      build,
      peer,
      channel: true,
      url: page.url(),
      tabs: context.pages().length,
      authorized: true,
      online: true,
    }),
    count: async (_, selector) => {
      const count = await page.locator(selector).count();
      if (
        client === 'k' &&
        !mobile &&
        locale === 'en' &&
        count < 2 &&
        process.env.ANYGRAM_SELECTOR_SCREENSHOT
      ) {
        await page.locator('output').evaluate(
          (element, label) => {
            element.textContent = label;
          },
          `${selector}   →   ${count} ${count === 1 ? 'match' : 'matches'}`
        );
        await page
          .locator('main')
          .screenshot({ path: process.env.ANYGRAM_SELECTOR_SCREENSHOT });
      }
      return count;
    },
    verify: () => ({ ...request, source: 'server', pending: false }),
  };
  const result = Promise.withResolvers();
  const close = mountTelegramWeb(
    {
      client,
      page,
      commander,
      account,
      profile,
      build,
      role: 'user',
      enabled: true,
      operations: ['inspect'],
      driver,
      pacing: { run: (_m, _p, _o, fn) => fn() },
      store: { transaction: (_k, fn) => fn({}) },
    },
    async (invoke) => {
      try {
        await assert.rejects(invoke(request), { reason: 'ambiguous-message' });
        await page
          .locator('article')
          .last()
          .evaluate((element) => element.remove());
        result.resolve(await invoke(request));
      } catch (error) {
        result.reject(error);
      }
    }
  );
  try {
    await context.route('**/*', (route) =>
      route.request().url() === url
        ? route.fulfill({
            contentType: 'text/html',
            body: `<meta charset="utf-8"><style>
            main{font:16px sans-serif; padding:20px;background:#eef5fc;color:#194563;max-width:520px}
            article{background:white;padding:12px;border-radius:12px;margin:12px 0}
            output{font:14px monospace}
            </style><main>Offline fixture · Web ${client.toUpperCase()} · Channel message 42
            <article ${marker}>${text} · ${client === 'k' ? 'data-mid 4294967338' : 'data-message-id 42'}</article>
            <article ${marker}>${text}</article><output></output></main>`,
          })
        : route.abort()
    );
    await page.goto(url);
    navigationManager.emit('onPageReady', { url });
    assert.equal((await result.promise).state, 'verified');
  } finally {
    await close();
    await commander.destroy();
    await context.close();
  }
}
if (process.argv[3]) {
  const { chromium } = await import(process.argv[3]);
  const browser = await chromium.launch();
  try {
    for (const client of ['a', 'k']) {
      for (const locale of ['en', 'ru']) {
        for (const mobile of [false, true]) {
          await inspectFixture(browser, client, locale, mobile);
        }
      }
    }
    assert.equal(browser.contexts().length, 0);
  } finally {
    await browser.close();
  }
}
