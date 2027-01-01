// Test the published trigger manager without launching an authenticated profile.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { mountTelegramWeb } from '../src/web.js';
const root =
  process.argv[2] ??
  `${import.meta.dirname}/web-runtime/node_modules/browser-commander/src/core`;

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

const writes = [
  'archive',
  'unarchive',
  'send',
  'edit',
  'reply',
  'pin',
  'unpin',
  'reaction',
  'unreact',
];

const fixtureOperations = [
  'draft',
  'dialogs',
  'inspect',
  'schedule',
  'thread',
  'search',
  ...writes,
];

function mismatches(item) {
  const cases = [{ peer: '-100124' }];
  if (item.reaction) {
    cases.push({ chosen: !item.chosen }, { actor: '2' });
  }
  if (item.archived !== undefined) {
    cases.push({ archived: !item.archived });
  }
  if (item.pinned !== undefined) {
    cases.push({ pinned: !item.pinned });
  }
  if (item.replyTo) {
    cases.push({ replyTo: '41' });
  }
  return cases;
}

function writeFixture(request, key, operation, text) {
  const { account, client, peer } = request;
  const reaction = ['reaction', 'unreact'].includes(operation);
  const archive = ['archive', 'unarchive'].includes(operation);
  const pin = ['pin', 'unpin'].includes(operation);
  const input = {
    account,
    client,
    peer,
    key,
    operation,
    ...(!pin && !archive && { text: reaction ? '🙂' : `${text} 🙂` }),
    write: true,
  };
  if (!archive && operation !== 'send') {
    input.message = request.message;
  }
  const item = {
    ...input,
    ...(archive
      ? { archived: operation === 'archive' }
      : { message: input.message ?? '43' }),
    ...(operation === 'reply' && {
      message: '44',
      replyTo: request.message,
      replyPeer: peer,
    }),
    ...(reaction && {
      actor: account,
      reaction: input.text,
      chosen: operation === 'reaction',
    }),
    ...(pin && { pinned: operation === 'pin' }),
    source: 'server',
    sender: account,
  };
  return { input, item, archive, reaction, pin };
}

async function inspectSchedule(page, invoke, request) {
  const queue = page.locator('summary[data-scheduled]');
  const scheduled = {
    ...request,
    operation: 'schedule',
    key: `${request.key}-schedule`,
  };
  await assert.rejects(invoke(scheduled), { reason: 'wrong-view' });
  await queue.click();
  await assert.rejects(invoke(request), { reason: 'wrong-view' });
  assert.deepEqual(await invoke(scheduled), {
    key: scheduled.key,
    state: 'verified',
    message: request.message,
    scheduledAt: 2147483646,
  });
  await queue.click();
}

async function exercise({ invoke, request, page, text, verified, submitted }) {
  const { peer } = request;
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
  const dialog = {
    ...request,
    message: undefined,
    operation: 'dialogs',
    key: `${request.key}-dialog`,
  };
  const row = page.locator('[data-dialog]');
  await row.evaluate((element) => {
    element.dataset.archived = 'true';
  });
  assert.equal((await invoke(dialog)).state, 'uncertain');
  await row.evaluate((element) => {
    element.dataset.archived = 'false';
  });
  assert.deepEqual(await invoke(dialog), {
    key: dialog.key,
    state: 'verified',
    peer,
    archived: false,
  });
  await inspectSchedule(page, invoke, request);
  const root = page.locator('summary[data-thread]');
  const thread = {
    ...request,
    operation: 'thread',
    topic: '5',
    key: `${request.key}-thread`,
  };
  await assert.rejects(invoke(thread), { reason: 'wrong-target' });
  await root.click();
  assert.deepEqual(await invoke(thread), {
    key: thread.key,
    state: 'verified',
    topic: '5',
    message: request.message,
  });
  await root.click();
  const search = {
    ...request,
    operation: 'search',
    text,
    key: `${request.key}-find`,
  };
  delete search.message;
  assert.deepEqual(await invoke(search), {
    key: search.key,
    state: 'verified',
    message: request.message,
  });
  await checkDraft(page, invoke, request, verified, submitted, text);
  for (const operation of writes) {
    const key = `${request.key}-${operation}`;
    const { input, item, archive, reaction, pin } = writeFixture(
      request,
      key,
      operation,
      text
    );
    verified.set(key, { ...item, pending: true });
    assert.equal((await invoke(input)).state, 'uncertain');
    assert.equal(
      await page.locator('output').textContent(),
      input.text ?? operation
    );
    for (const mismatch of mismatches(item)) {
      verified.set(key, { ...item, pending: false, ...mismatch });
      assert.equal((await invoke(input)).state, 'uncertain');
    }
    verified.set(key, { ...item, pending: false });
    assert.deepEqual(await invoke(input), {
      key,
      state: 'verified',
      ...(archive
        ? { peer, archived: item.archived }
        : { message: item.message }),
      ...(reaction && { reaction: input.text, chosen: item.chosen }),
      ...(pin && { pinned: item.pinned }),
      ...(operation === 'reply' && { replyTo: request.message }),
    });
    verified.clear();
    assert.equal((await invoke(input)).state, 'verified');
    assert.equal(submitted.filter((value) => value === key).length, 1);
  }
  assert.equal(await page.getByRole('searchbox').inputValue(), text);
  assert.equal(
    await page.locator('output').getAttribute('data-events'),
    String(writes.length)
  );
  return receipt;
}

async function checkDraft(page, invoke, request, verified, submitted, text) {
  const { account, client, peer } = request;
  const key = `${request.key}-draft`;
  const input = {
    key,
    client,
    account,
    peer,
    operation: 'draft',
    write: true,
    text: `${text} 🙂`,
  };
  const item = { ...input, source: 'server', pending: false, draftDate: 12 };
  verified.set(key, { ...item, pending: true });
  assert.equal((await invoke(input)).state, 'uncertain');
  assert.equal(await page.locator('output').getAttribute('data-events'), '0');
  verified.set(key, { ...item, text: 'different' });
  assert.equal((await invoke(input)).state, 'uncertain');
  verified.set(key, item);
  assert.deepEqual(await invoke(input), {
    key,
    state: 'verified',
    peer,
    draftDate: 12,
  });
  assert.equal(submitted.filter((value) => value === key).length, 1);
  await page.getByRole('textbox', { name: 'message', exact: true }).fill('');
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
    <aside data-dialog="-1000000000123" data-archived="false">Dialog</aside>
    <details><summary data-scheduled="42">Queue</summary>42</details>
    <details><summary data-thread="5">#5</summary>42</details>
    <input type="search" aria-label="search"><input aria-label="message">${writes.map((operation) => `<button>${operation}</button>`).join('')}
    <script>
      const preview = document.querySelector('output');
      for (const button of document.querySelectorAll('button')) {
        button.onclick = () => {
          preview.textContent = document.querySelector('[aria-label="message"]').value;
          preview.dataset.events = String(Number(preview.dataset.events) + 1);
        };
      }
    </script>`;
}

async function countTargets({ page, client, locale, mobile }, selector) {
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
}

function fixtureReader(page, text, account, verified, submitted) {
  return async (_, input) => {
    if (input.operation === 'search') {
      await page.getByRole('searchbox').fill(input.text);
      return {
        ...input,
        source: 'server',
        message: '42',
        pending: false,
        text,
        complete: true,
        exactMatches: 1,
      };
    }
    if (input.operation === 'draft' && !submitted.includes(input.key)) {
      return {
        key: input.key,
        account,
        peer: input.peer,
        source: 'server',
        pending: false,
        emptyDraft: true,
      };
    }
    if (input.operation === 'schedule') {
      return {
        ...input,
        source: 'server',
        pending: false,
        scheduledAt: 2147483646,
      };
    }
    if (['inspect', 'thread'].includes(input.operation)) {
      return { ...input, source: 'server', pending: false };
    }
    if (
      ['dialogs', 'archive', 'unarchive'].includes(input.operation) &&
      !submitted.includes(input.key)
    ) {
      return {
        ...input,
        source: 'server',
        pending: false,
        archived: input.operation === 'unarchive',
      };
    }
    if (
      ['pin', 'unpin'].includes(input.operation) &&
      !submitted.includes(input.key)
    ) {
      return {
        ...input,
        source: 'server',
        pending: false,
        pinned: input.operation === 'unpin',
      };
    }
    if (
      ['reaction', 'unreact'].includes(input.operation) &&
      !submitted.includes(input.key)
    ) {
      return {
        ...input,
        source: 'server',
        pending: false,
        actor: account,
        reaction: input.text,
        chosen: input.operation === 'unreact',
        availableFree: true,
      };
    }
    return verified.get(input.key);
  };
}
function offlineContext(browser, locale, mobile) {
  return browser.newContext({
    locale,
    viewport: mobile
      ? { width: 390, height: 800 }
      : { width: 1280, height: 768 },
    serviceWorkers: 'block',
    // Firefox rejects offline navigation before dispatching local route handlers.
    // Block external connections during bootstrap, then switch to offline mode.
    proxy: { server: 'http://127.0.0.1:1' },
  });
}

async function fillComposer(page, input) {
  await page
    .getByRole('textbox', { name: 'message', exact: true })
    .fill(input.text ?? input.operation);
  if (input.operation !== 'draft') {
    await page
      .getByRole('button', { name: input.operation, exact: true })
      .click();
  }
}

export async function inspectFixture(
  browser,
  client,
  locale,
  mobile,
  scenario = exercise,
  verify
) {
  const context = await offlineContext(browser, locale, mobile);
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
  const peer = '-1000000000123';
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
    inspect: async () => ({
      scheduledMessage: (await page
        .locator('details[open] > summary[data-scheduled]')
        .count())
        ? '42'
        : undefined,
      topic: (await page
        .locator('details[open] > summary[data-thread]')
        .count())
        ? await page
            .locator('details[open] > summary[data-thread]')
            .getAttribute('data-thread')
        : undefined,
      account,
      profile,
      build,
      peer,
      channel: true,
      url: page.url(),
      tabs: context.pages().length,
      authorized: true,
      canDraft: true,
      plainComposer: true,
      draftText: await page
        .getByRole('textbox', { name: 'message', exact: true })
        .inputValue(),
      canArchive: true,
      exactDialogs: await page.locator(`[data-dialog="${peer}"]`).count(),
      dialogArchived:
        (await page.locator('[data-dialog]').getAttribute('data-archived')) ===
        'true',
      canPin: true,
      silentPin: true,
      sendAs: account,
      canSendFree: true,
      editableMessage: request.message,
      editAuthor: account,
      freeReactions: ['🙂'],
      online: true,
    }),
    count: (_, selector) =>
      countTargets({ page, client, locale, mobile }, selector),
    async submit(_, input) {
      // Only the in-memory fixture handles these events. Neither a button
      // click nor its optimistic text is a source of server evidence.
      assert.ok(
        [...intents.values()].some(
          (intent) => intent.fingerprint && !intent.result
        )
      );
      await fillComposer(page, input);
      submitted.push(input.key);
    },
    verify: verify ?? fixtureReader(page, text, account, verified, submitted),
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
      operations: fixtureOperations,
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
        const receipt = await scenario({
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
    const receipt = await result.promise;
    assert.equal(receipt.state, 'verified');
    return receipt;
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
