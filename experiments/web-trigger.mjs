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

async function exercise({ invoke, request, page, text, verified, submitted }) {
  const { account, client, peer } = request;
  const context = page.context();
  await assert.rejects(invoke(request), { reason: 'ambiguous-message' });
  await page
    .locator('article')
    .last()
    .evaluate((element) => element.remove());
  const receipt = await invoke(request);
  const second = await context.newPage();
  try {
    await assert.rejects(invoke(request), { reason: 'unavailable' });
  } finally {
    await second.close();
  }
  for (const operation of ['send', 'edit', 'reply', 'pin', 'unpin']) {
    const key = `${request.key}-${operation}`;
    const pin = ['pin', 'unpin'].includes(operation);
    const input = {
      account,
      client,
      peer,
      key,
      operation,
      ...(!pin && { text: `${text} 🙂` }),
      write: true,
    };
    if (operation !== 'send') {
      input.message = request.message;
    }
    const item = {
      ...input,
      message: input.message ?? '43',
      ...(operation === 'reply' && {
        message: '44',
        replyTo: request.message,
        replyPeer: peer,
      }),
      ...(pin && { pinned: operation === 'pin' }),
      source: 'server',
      sender: account,
    };
    verified.set(key, { ...item, pending: true });
    assert.equal((await invoke(input)).state, 'uncertain');
    assert.equal(
      await page.locator('output').textContent(),
      input.text ?? operation
    );
    if (pin) {
      verified.set(key, { ...item, pending: false, pinned: !item.pinned });
      assert.equal((await invoke(input)).state, 'uncertain');
    }
    verified.set(key, { ...item, pending: false, peer: '-100124' });
    assert.equal((await invoke(input)).state, 'uncertain');
    if (operation === 'reply') {
      verified.set(key, { ...item, pending: false, replyTo: '41' });
      assert.equal((await invoke(input)).state, 'uncertain');
    }
    verified.set(key, { ...item, pending: false });
    assert.deepEqual(await invoke(input), {
      key,
      state: 'verified',
      message: item.message,
      ...(pin && { pinned: item.pinned }),
      ...(operation === 'reply' && { replyTo: request.message }),
    });
    verified.clear();
    assert.equal((await invoke(input)).state, 'verified');
    assert.equal(submitted.filter((value) => value === key).length, 1);
  }
  assert.equal(await page.locator('output').getAttribute('data-events'), '5');
  return receipt;
}

function fixturePage(client, text) {
  const marker =
    client === 'a'
      ? 'data-testid="message" data-message-id="42"'
      : 'class="bubble" data-mid="4294967338"';
  return `<meta charset="utf-8"><style>
    main{font:16px sans-serif; padding:20px;background:#eef5fc;color:#194563;max-width:520px}
    article{background:white;padding:12px;border-radius:12px;margin:12px 0}
    output{font:14px monospace}
    </style><main>Offline fixture · Web ${client.toUpperCase()} · Channel message 42
    <article ${marker}>${text} · ${client === 'k' ? 'data-mid 4294967338' : 'data-message-id 42'}</article>
    <article ${marker}>${text}</article><output data-events="0"></output></main>
    <input aria-label="message"><button>send</button><button>edit</button><button>reply</button><button>pin</button><button>unpin</button>
    <script>
      const preview = document.querySelector('output');
      for (const button of document.querySelectorAll('button')) {
        button.onclick = () => {
          preview.textContent = document.querySelector('input').value;
          preview.dataset.events = String(Number(preview.dataset.events) + 1);
        };
      }
    </script>`;
}

async function inspectFixture(browser, client, locale, mobile) {
  const context = await browser.newContext({
    locale,
    viewport: mobile
      ? { width: 390, height: 800 }
      : { width: 1280, height: 768 },
    serviceWorkers: 'block',
    // Firefox rejects offline navigation before dispatching local route handlers.
    // Block external connections during bootstrap, then switch to offline mode.
    proxy: { server: 'http://127.0.0.1:1' },
  });
  const url = `https://web.telegram.org/${client}/`;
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
  const intents = new Map();
  const submitted = [];
  const verified = new Map();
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
      canPin: true,
      silentPin: true,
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
    async submit(_, input) {
      // Only the in-memory fixture handles these events. Neither a button
      // click nor its optimistic text is a source of server evidence.
      assert.ok(
        [...intents.values()].some(
          (intent) => intent.fingerprint && !intent.result
        )
      );
      await page.getByRole('textbox').fill(input.text ?? input.operation);
      await page
        .getByRole('button', { name: input.operation, exact: true })
        .click();
      submitted.push(input.key);
    },
    verify(_, input) {
      if (input.operation === 'inspect') {
        return { ...input, source: 'server', pending: false };
      }
      return verified.get(input.key);
    },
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
      operations: ['inspect', 'send', 'edit', 'reply', 'pin', 'unpin'],
      driver,
      pacing: { run: (_m, _p, _o, fn) => fn() },
      store: {
        transaction(key, fn) {
          if (!intents.has(key)) {
            intents.set(key, {});
          }
          return fn(intents.get(key));
        },
      },
    },
    async (invoke) => {
      try {
        const receipt = await exercise({
          invoke,
          request,
          page,
          text,
          verified,
          submitted,
        });
        result.resolve(receipt);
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
            body: fixturePage(client, text),
          })
        : route.abort()
    );
    await page.goto(url);
    await context.setOffline(true);
    navigationManager.emit('onPageReady', { url });
    assert.equal((await result.promise).state, 'verified');
  } finally {
    await close();
    await commander.destroy();
    await context.close();
  }
}
async function exerciseBrowser(browser) {
  for (const client of ['a', 'k']) {
    for (const locale of ['en', 'ru']) {
      for (const mobile of [false, true]) {
        await inspectFixture(browser, client, locale, mobile);
      }
    }
  }
}
if (process.argv[3]) {
  const engines = await import(process.argv[3]);
  for (const name of ['chromium', 'firefox', 'webkit']) {
    const browser = await engines[name].launch();
    try {
      await exerciseBrowser(browser);
      assert.equal(browser.contexts().length, 0);
      console.log(name, browser.version(), '8 isolated A/K contexts verified');
    } finally {
      await browser.close();
    }
  }
}
