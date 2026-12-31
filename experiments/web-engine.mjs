#!/usr/bin/env node
// A dedicated, network-isolated bridge process. No personal accounts.
import assert from 'node:assert/strict';
import { Anygram, createAdapter } from '../src/index.js';
import { secretRpcPeer } from './secret-rpc-peer.mjs';
import { isolatedJournal } from '../tests/fixtures/durability.js';
import { serveWeb, readWebEvidence } from '../src/web.js';
import { inspectFixture } from './web-trigger.mjs';
import {
  chromium,
  firefox,
  webkit,
} from './web-runtime/node_modules/playwright/index.mjs';

function respond(request, edited) {
  const peer = { _: 'peerChannel', channel_id: 123n };
  if (request._ === 'users.getUsers') {
    return [{ _: 'user', id: 11n, self: true }];
  }
  if (request._ === 'messages.getDialogs') {
    return {
      _: 'messages.dialogs',
      dialogs: [
        {
          _: 'dialog',
          peer,
          top_message: 42,
          read_inbox_max_id: 0,
          read_outbox_max_id: 0,
          unread_count: 0,
          unread_mentions_count: 0,
          unread_reactions_count: 0,
          unread_poll_votes_count: 0,
          notify_settings: { _: 'peerNotifySettings' },
        },
      ],
      messages: [],
      users: [],
      chats: [
        {
          _: 'channel',
          id: 123n,
          title: 'Offline',
          access_hash: 456n,
          photo: { _: 'chatPhotoEmpty' },
          date: 1,
        },
      ],
    };
  }
  assert.equal(request._, 'channels.getMessages');
  assert.equal(request.channel.channel_id, 123n);
  assert.equal(request.channel.access_hash, 456n);
  assert.equal(request.id[0].id, 42);
  const message = {
    _: 'message',
    peer_id: peer,
    id: 42,
    date: 1,
    out: true,
    from_id: { _: 'peerUser', user_id: 11n },
    message: edited ? '🙂' : 'before',
  };
  return {
    _: 'messages.channelMessages',
    pts: 2,
    count: 1,
    messages: [message],
    topics: [],
    chats: [],
    users: [],
  };
}

async function matrix(input) {
  const { client } = input;
  assert.deepEqual(input, {
    key: 'matrix',
    client,
    account: '11',
    peer: '-1000000000123',
    message: '42',
    operation: 'edit',
    write: true,
    text: '🙂',
  });
  let edited = false;
  async function edit({ invoke, page, submitted }) {
    edited = false;
    await assert.rejects(invoke(input), { reason: 'ambiguous-message' });
    await page
      .locator('article')
      .last()
      .evaluate((element) => element.remove());
    assert.equal((await invoke(input)).state, 'uncertain');
    assert.equal(await page.locator('output').textContent(), '🙂');
    // The local RPC peer now observes the edit, after a stale first read.
    edited = true;
    const receipt = await invoke(input);
    assert.deepEqual(submitted, [input.key]);
    assert.equal(await page.locator('output').getAttribute('data-events'), '1');
    return receipt;
  }
  let result;
  for (const engine of [chromium, firefox, webkit]) {
    const browser = await engine.launch();
    try {
      const server = await secretRpcPeer((request) => respond(request, edited));
      try {
        const api = new Anygram({
          adapters: [createAdapter('mtproto', server.client)],
          durability: isolatedJournal(),
        });
        for (const locale of ['en', 'ru']) {
          for (const mobile of [false, true]) {
            const receipt = await inspectFixture(
              browser,
              client,
              locale,
              mobile,
              edit,
              (_, request, signal) => readWebEvidence(api, request, signal)
            );
            assert.equal(browser.contexts().length, 0);
            result ??= receipt;
            assert.deepEqual(receipt, result);
          }
        }
      } finally {
        await server.close();
      }
    } finally {
      await browser.close();
    }
  }
  return result;
}

await serveWeb(matrix, new globalThis.AbortController().signal);
