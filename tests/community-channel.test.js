import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import {
  communityFixture,
  communityStore,
} from './fixtures/community-harness.js';

const id = -1000000000007;
const channel = { type: 'channel', username: 'community_posts', id };
const transferred = { ...channel, id: id - 1 };

it('targets the numeric channel for membership, publication and cleanup', async () => {
  const f = await communityFixture();
  try {
    await f.callback(1, 'lift_message');
    await f.text(1, 'updated');
    assert.equal(JSON.parse(f.store.value).channelId, id);
    for (const method of ['getChatMember', 'deleteMessage']) {
      assert.equal(
        f.calls.find((c) => c.method === method)?.params.chat_id,
        id
      );
    }
    assert.equal(f.posts()[0].params.chat_id, id);
  } finally {
    await f.app.close();
  }
});

for (const phase of ['prompt', 'cleanup']) {
  it(`rejects a transferred handle when resuming ${phase}`, async () => {
    const store = communityStore();
    let f = await communityFixture({
      store,
      onCall(method) {
        if (method === 'deleteMessage') {
          throw new Error('denied');
        }
      },
    });
    try {
      await f.callback(1, 'lift_message');
      if (phase === 'cleanup') {
        await assert.rejects(f.text(1, 'replacement'), /denied/);
      }
      await f.app.close();
      const saved = store.value;
      f = await communityFixture({
        store,
        onCall: (method) => (method === 'getChat' ? transferred : undefined),
      });
      await assert.rejects(
        f.text(1, phase === 'prompt' ? 'new' : '/status'),
        /channel/
      );
      assert.equal(f.posts().length, 0);
      assert.equal(store.value, saved);
    } finally {
      await f.app.close();
    }
  });
}

it('rejects a matching username and text in a receipt for another channel', async () => {
  const f = await communityFixture({
    onCall(method, params) {
      if (
        method === 'sendMessage' &&
        params.text === 'replacement\n\n@user_1'
      ) {
        return { chat: transferred, message_id: 110, text: params.text };
      }
    },
  });
  try {
    await f.callback(1, 'lift_message');
    await assert.rejects(f.text(1, 'replacement'), /unconfirmed/);
    assert(!f.calls.some((c) => c.method === 'deleteMessage'));
    assert.equal(
      JSON.parse(f.store.value).users[1].pending.phase,
      'publishing'
    );
  } finally {
    await f.app.close();
  }
});

for (const peer of [
  undefined,
  { _: 'peerChannel', channel_id: 8n },
  { _: 'peerChat', chat_id: 7n },
]) {
  it(`rejects a search result with ${peer ? peer._ : 'no peer'} outside the verified channel`, async () => {
    const f = await communityFixture({
      search: async () => [{ id: 5, message: 'old\n\n@user_1', peer_id: peer }],
    });
    try {
      await assert.rejects(f.callback(1, 'lift_message'), /channel/);
      assert.equal(f.store.writes.length, 0);
    } finally {
      await f.app.close();
    }
  });
}

it('requires an explicit channel ID to adopt a populated legacy journal', async () => {
  const store = communityStore();
  for (const channelId of [undefined, null, -7, '-1000000000007', 1]) {
    store.value = JSON.stringify({
      version: 1,
      users: { 1: { postId: 5 } },
      channelId,
    });
    await assert.rejects(communityFixture({ store }), /channel/);
  }
});

it('checks posting authority even if an author skips the menu', async () => {
  for (const [method, reply] of [
    ['getMe', { id: 123, is_bot: false }],
    ['getChatMember', { status: 'member' }],
    ['getChatMember', { status: 'creator', user: { id: 123 } }],
  ]) {
    const f = await communityFixture({
      onCall: (key) => (key === method ? reply : undefined),
    });
    try {
      await assert.rejects(f.callback(1), /bot|permission/);
      assert.equal(f.store.value, '');
    } finally {
      await f.app.close();
    }
  }
});

it('does not attribute text to a username lost since the prompt', async () => {
  const f = await communityFixture();
  try {
    await f.callback(1);
    await f.update({
      message: {
        chat: { id: 1001 },
        from: { id: 1, username: 'renamed' },
        text: 'updated',
      },
    });
    assert.equal(f.posts().length, 0);
    assert.equal(JSON.parse(f.store.value).users[1].pending, undefined);
    assert.equal(JSON.parse(f.store.value).users[1].postAt, undefined);
  } finally {
    await f.app.close();
  }
});

it('ignores commands addressed to other bots and messages on behalf of a chat', async () => {
  const f = await communityFixture();
  try {
    await f.text(1, '/start@other_bot');
    assert(!f.calls.some((c) => c.params.reply_markup));
    await f.text(1, '/start@COMMUNITY_fixture_bot');
    assert.equal(f.calls.filter((c) => c.params.reply_markup).length, 1);
    await f.callback(1);
    await f.text(1, '/cancel@other_bot');
    await f.update({
      message: {
        chat: { id: 1001 },
        from: { id: 1, username: 'user_1' },
        sender_chat: { id: -100 },
        text: 'other',
      },
    });
    await f.text(1, 'correct');
    assert.deepEqual(
      f.posts().map((c) => c.params.text),
      ['correct\n\n@user_1']
    );
  } finally {
    await f.app.close();
  }
});
