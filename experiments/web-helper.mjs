#!/usr/bin/env node
// Inert conformance helper. Never opens a browser or contacts Telegram.
import { serveWeb } from '../src/web.js';
import assert from 'node:assert/strict';
await serveWeb((r) => {
  assert.equal(process.env.ANYGRAM_TEST_SECRET, undefined);
  assert.equal(r.account, '1');
  assert.equal(r.peer, '-100');
  assert.equal(r.operation, 'edit');
  assert.equal(r.text, '🙂');
  assert.equal(r.message, '7');
  assert.equal(r.write, true);
  assert.ok(['a', 'k'].includes(r.client));
  return {
    key: r.key,
    message: r.key === 'wrong' ? '8' : '7',
    state: r.key === 'pending' ? 'uncertain' : 'verified',
  };
}, new globalThis.AbortController().signal);
