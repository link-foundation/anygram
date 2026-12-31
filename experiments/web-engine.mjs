#!/usr/bin/env node
// A dedicated, network-isolated bridge process. No personal accounts.
import assert from 'node:assert/strict';
import { serveWeb } from '../src/web.js';
import { inspectFixture } from './web-trigger.mjs';
import {
  chromium,
  firefox,
  webkit,
} from './web-runtime/node_modules/playwright/index.mjs';

async function matrix(input) {
  const { client } = input;
  assert.deepEqual(input, {
    key: 'matrix',
    client,
    account: '11',
    peer: '-100123',
    message: '42',
    operation: 'edit',
    write: true,
    text: '🙂',
  });
  async function edit({ invoke, page, verified, submitted, request }) {
    await assert.rejects(invoke(input), { reason: 'ambiguous-message' });
    await page
      .locator('article')
      .last()
      .evaluate((element) => element.remove());
    assert.equal((await invoke(input)).state, 'uncertain');
    assert.equal(await page.locator('output').textContent(), '🙂');
    // The test server reports the expected edit after an initial lost response.
    verified.set(input.key, {
      ...request,
      key: input.key,
      source: 'server',
      sender: '11',
      text: '🙂',
      pending: false,
    });
    const receipt = await invoke(input);
    assert.deepEqual(submitted, [input.key]);
    assert.equal(await page.locator('output').getAttribute('data-events'), '1');
    return receipt;
  }
  let result;
  for (const engine of [chromium, firefox, webkit]) {
    const browser = await engine.launch();
    try {
      for (const locale of ['en', 'ru']) {
        for (const mobile of [false, true]) {
          const receipt = await inspectFixture(
            browser,
            client,
            locale,
            mobile,
            edit
          );
          assert.equal(browser.contexts().length, 0);
          if (result) {
            assert.deepEqual(receipt, result);
          }
          result = receipt;
        }
      }
    } finally {
      await browser.close();
    }
  }
  return result;
}

await serveWeb(matrix, new globalThis.AbortController().signal);
