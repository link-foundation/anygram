import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import {
  communityFixture,
  communityStore,
} from './fixtures/community-harness.js';

function topic(fixture, user, thread) {
  const from = { id: user, username: `user_${user}` };
  const target = { chat: { id: -1007 }, message_thread_id: thread };
  return {
    press: (id) =>
      fixture.update({
        callback_query: {
          id,
          from,
          message: { ...target, message_id: 1 },
          data: 'post_message',
        },
      }),
    send: (text) =>
      fixture.update({ message: { ...target, from, message_id: 2, text } }),
  };
}

it('isolates forum conversations through restart and enforces one daily post across concurrent topics', async () => {
  const store = communityStore();
  let f = await communityFixture({ store });
  try {
    const first = topic(f, 1, 7);
    await first.send('/start');
    await Promise.all([
      first.press('first'),
      topic(f, 1, 8).press('second'),
      topic(f, 2, 7).press('third'),
    ]);
    assert.deepEqual(
      f.calls
        .filter((c) => c.method === 'sendMessage')
        .map((c) => c.params.message_thread_id),
      [7, 7, 8, 7]
    );
    await f.app.close();
    f = await communityFixture({ store });
    const a = topic(f, 1, 7),
      b = topic(f, 1, 8),
      c = topic(f, 2, 7);
    await topic(f, 1, 9).send('wrong topic');
    await topic(f, 2, 8).send('/cancel');
    assert.equal(f.calls.length, 0);
    await a.send('/status');
    await b.send('/cancel');
    await b.send('cancelled');
    await b.press('fourth');
    await Promise.all([a.send('one'), b.send('late'), c.send('two')]);
    assert.deepEqual(
      f.posts().map((p) => p.params.text),
      ['one\n\n@user_1', 'two\n\n@user_2']
    );
    assert(f.posts().every((p) => !('message_thread_id' in p.params)));
    assert.deepEqual(
      f.calls
        .filter(
          (c) =>
            c.method === 'sendMessage' && String(c.params.chat_id) === '-1007'
        )
        .map((c) => c.params.message_thread_id),
      [7, 8, 8, 7, 7]
    );
  } finally {
    await f.app.close();
  }
});

it('acknowledges replay after restart without reopening cancelled forum prompts', async () => {
  const store = communityStore();
  let f = await communityFixture({ store });
  try {
    await topic(f, 1, 7).press('opaque');
    await topic(f, 1, 7).send('/cancel');
    await f.app.close();
    f = await communityFixture({ store });
    await topic(f, 1, 7).press('opaque');
    await topic(f, 1, 7).send('unrelated');
    assert.deepEqual(
      f.calls.map((c) => c.method),
      ['answerCallbackQuery']
    );
  } finally {
    await f.app.close();
  }
});

for (const ownerOf of [undefined, () => 2]) {
  it(`refuses a reassigned username with ${ownerOf ? 'conflicting' : 'missing'} ownership`, async () => {
    const f = await communityFixture({ ownerOf });
    try {
      await f.callback(1, 'lift_message');
      await f.text(1, 'not my post');
      assert.equal(f.posts().length, 0);
    } finally {
      await f.app.close();
    }
  });
}

for (const [name, override] of Object.entries({
  channel: {
    chat: { id: -1000000000007, type: 'channel', username: 'elsewhere' },
  },
  original: { message_id: 5 },
  body: { text: 'wrong' },
  missing: { chat: undefined },
})) {
  it(`holds the original on mismatched replacement evidence (${name})`, async () => {
    const f = await communityFixture({
      onCall(method, params) {
        if (method === 'sendMessage' && params.chat_id === -1000000000007) {
          return {
            chat: {
              id: -1000000000007,
              type: 'channel',
              username: 'community_posts',
            },
            message_id: 101,
            text: params.text,
            ...override,
          };
        }
      },
    });
    try {
      await f.callback(1, 'lift_message');
      await assert.rejects(f.text(1, 'replace'), /publication/);
      assert.equal(f.posts().length, 1);
      assert.equal(
        JSON.parse(f.store.value).users[1].pending.phase,
        'publishing'
      );
    } finally {
      await f.app.close();
    }
  });
}

it('retains cleanup on false deletion', async () => {
  const f = await communityFixture({
    onCall: (method) => (method === 'deleteMessage' ? false : undefined),
  });
  try {
    await f.callback(1, 'lift_message');
    await assert.rejects(f.text(1, 'replace'), /deletion/);
    assert.equal(JSON.parse(f.store.value).users[1].pending.phase, 'cleanup');
  } finally {
    await f.app.close();
  }
});

it('keeps an ambiguous 5xx send pending when its envelope says 400', async () => {
  const f = await communityFixture({
    onCall(method, params) {
      if (method === 'sendMessage' && params.chat_id === -1000000000007) {
        throw Object.assign(new Error('bad gateway'), {
          error_code: 400,
          httpStatus: 502,
        });
      }
    },
  });
  try {
    await f.callback(1);
    await assert.rejects(f.text(1, 'sent?'), /gateway/);
    assert.equal(
      JSON.parse(f.store.value).users[1].pending.phase,
      'publishing'
    );
  } finally {
    await f.app.close();
  }
});

it('leaves multiple exact recovery matches unresolved without deleting the original', async () => {
  let sent = false;
  const f = await communityFixture({
    onCall(method, params) {
      if (method === 'sendMessage' && params.chat_id === -1000000000007) {
        sent = true;
        throw new Error('lost');
      }
    },
    search: async () =>
      sent
        ? [102, 101].map((id) => ({
            id,
            message: 'same\n\n@user_1',
            date: 1000000,
          }))
        : [{ id: 5, message: 'old\n\n@user_1' }],
  });
  try {
    await f.callback(1, 'lift_message');
    await assert.rejects(f.text(1, 'same'), /lost/);
    await f.text(1, '/status');
    assert.equal(
      JSON.parse(f.store.value).users[1].pending.phase,
      'publishing'
    );
    assert.equal(f.posts().length, 1);
  } finally {
    await f.app.close();
  }
});

it('preserves large direct-message topic IDs and rejects ambiguous or missing targets', async () => {
  const f = await communityFixture();
  const from = { id: 1, username: 'user_1' },
    chat = { id: -1007, is_direct_messages: true };
  const topicId = 2 ** 48 + 7;
  const origin = {
    chat,
    from,
    message_id: 1,
    direct_messages_topic: { topic_id: topicId },
  };
  try {
    await f.update({
      callback_query: {
        id: 'direct',
        from,
        message: origin,
        data: 'post_message',
      },
    });
    for (const override of [
      { direct_messages_topic: { topic_id: topicId + 1 } },
      { message_thread_id: 7 },
      { direct_messages_topic: undefined },
      { direct_messages_topic: { topic_id: 2 ** 53 } },
    ]) {
      await f.update({ message: { ...origin, ...override, text: 'wrong' } });
    }
    assert.equal(f.posts().length, 0);
    await f.update({ message: { ...origin, text: 'right' } });
    assert.equal(f.posts()[0].params.text, 'right\n\n@user_1');
    assert.deepEqual(
      f.calls
        .filter((c) => String(c.params.chat_id) === '-1007')
        .map((c) => c.params.direct_messages_topic_id),
      [topicId, topicId]
    );
  } finally {
    await f.app.close();
  }
});

it('rejects a mismatched channel or unconfirmed posting permission before showing the menu', async () => {
  for (const [check, result] of [
    ['getChat', { type: 'channel', id: -1009, username: 'other' }],
    ['getChatMember', { status: 'administrator' }],
  ]) {
    const f = await communityFixture({
      onCall: (method) => (method === check ? result : undefined),
    });
    try {
      await assert.rejects(f.text(1, '/start'), /permission|channel/);
      assert(!f.calls.some((c) => c.params.reply_markup));
    } finally {
      await f.app.close();
    }
  }
});

it('does not resume a saved journal under another community channel', async () => {
  const f = await communityFixture();
  await f.callback(1);
  await f.app.close();
  await assert.rejects(
    communityFixture({ store: f.store, channelUsername: 'other_channel' }),
    /channel/
  );
});
