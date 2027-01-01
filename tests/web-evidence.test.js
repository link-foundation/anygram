import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { Anygram, createAdapter } from '../src/index.js';
import { readWebEvidence } from '../src/web.js';
import { secretRpcPeer } from '../experiments/secret-rpc-peer.mjs';

const me = { _: 'user', id: 1n, self: true, deleted: false, bot: false };
const peer = { _: 'peerChat', chat_id: 1007n };
const message = {
  _: 'message',
  peer_id: peer,
  id: 7,
  date: 10,
  out: true,
  from_id: { _: 'peerUser', user_id: 1n },
  message: 'hello',
};
const request = {
  account: '1',
  client: 'a',
  peer: '-1007',
  key: 'key',
  operation: 'inspect',
  message: '7',
};
const signal = new globalThis.AbortController().signal;
const page = (messages) => ({
  _: 'messages.messages',
  messages,
  topics: [],
  chats: [],
  users: [],
});
const dialog = {
  _: 'dialog',
  peer,
  folder_id: 1,
  top_message: 7,
  read_inbox_max_id: 0,
  read_outbox_max_id: 0,
  unread_count: 0,
  unread_mentions_count: 0,
  unread_reactions_count: 0,
  unread_poll_votes_count: 0,
  notify_settings: { _: 'peerNotifySettings' },
};
const reaction = {
  _: 'reactionCount',
  reaction: { _: 'reactionEmoji', emoticon: '🙂' },
  chosen_order: 0,
  count: 2,
};
const archive = {
  ...request,
  operation: 'archive',
  message: undefined,
  write: true,
};
const search = {
  ...request,
  operation: 'search',
  message: undefined,
  text: 'hello',
};
const schedule = { ...request, operation: 'schedule' };
const thread = { ...request, operation: 'thread', topic: '3' };
const direct = {
  ...message,
  reply_to: { _: 'messageReplyHeader', reply_to_msg_id: 3 },
};
const react = { ...request, operation: 'reaction', text: '🙂', write: true };

async function localEvidence(expected, exercise, selected = dialog) {
  const methods = [];
  const server = await secretRpcPeer((r) => {
    methods.push(r._);
    if (r._ === 'users.getUsers') {
      return [me];
    }
    if (r._ === 'messages.getPeerDialogs') {
      assert.deepEqual(r.peers, [
        { _: 'inputDialogPeer', peer: { _: 'inputPeerChat', chat_id: 1007n } },
      ]);
      return {
        _: 'messages.peerDialogs',
        dialogs: [selected],
        messages: [],
        chats: [],
        users: [],
        state: {
          _: 'updates.state',
          pts: 1,
          qts: 1,
          date: 10,
          seq: 1,
          unread_count: 0,
        },
      };
    }
    if (r._ === 'messages.getScheduledMessages') {
      assert.equal(r.peer.chat_id, 1007n);
      assert.deepEqual(r.id, [7]);
      return page([{ ...message, date: 2147483646 }]);
    }
    if (r._ === 'messages.getReplies') {
      assert.equal(r.peer.chat_id, 1007n);
      assert.deepEqual(
        [
          r.msg_id,
          r.offset_id,
          r.offset_date,
          r.add_offset,
          r.limit,
          r.max_id,
          r.min_id,
          r.hash,
        ],
        [3, 0, 0, 0, 1, 8, 6, 0n]
      );
      return page([direct]);
    }
    if (r._ === 'messages.search') {
      assert.equal(r.peer.chat_id, 1007n);
      assert.equal(r.q, 'hello');
      return page([message]);
    }
    assert.equal(r._, 'messages.getMessages');
    const id = r.id[0].id;
    const row = {
      ...message,
      id,
      pinned: true,
      reactions: { _: 'messageReactions', results: [reaction] },
    };
    if (id === 8) {
      row.reply_to = {
        _: 'messageReplyHeader',
        forum_topic: true,
        reply_to_msg_id: 7,
        reply_to_top_id: 3,
      };
    }
    return page([row]);
  });
  try {
    const client = new Anygram({
      adapters: [createAdapter('mtproto', server.client)],
    });
    const read = (req, hints) => readWebEvidence(client, req, signal, hints);
    await exercise(read);
    assert.equal(methods.length, expected);
  } finally {
    await server.close();
  }
}

it('distinguishes a plain synced draft, an empty draft and unsupported content', async () => {
  const input = { ...archive, operation: 'draft', text: 'hello' };
  const draft = { _: 'draftMessage', message: 'hello', date: 12 };
  await localEvidence(
    2,
    async (read) => {
      const item = await read(input);
      assert.equal(item?.text, input.text);
      assert.equal(item?.draftDate, draft.date);
    },
    { ...dialog, draft }
  );
  const check = (value) =>
    reader(message, {
      _: 'messages.peerDialogs',
      dialogs: [{ ...dialog, draft: value }],
    })(input);
  for (const value of [undefined, { _: 'draftMessageEmpty' }]) {
    assert.equal((await check(value)).emptyDraft, true);
  }
  for (const value of [
    null,
    { _: 'draftMessageEmpty', ai_style: {} },
    { ...draft, media: {} },
    { ...draft, reply_to: {} },
    { ...draft, entities: [{}] },
    { ...draft, date: 0 },
  ]) {
    assert.equal(await check(value), undefined);
  }
});

it('reads dialog membership and moves through a local Telegram RPC peer', async () => {
  await localEvidence(4, async (read) => {
    assert.equal(
      (await read({ ...archive, operation: 'dialogs', write: false })).archived,
      true
    );
    assert.equal((await read(archive)).archived, true);
  });
});

it('reads web evidence through the native client over a local Telegram RPC peer', async () => {
  await localEvidence(18, async (read) => {
    assert.equal((await read(schedule)).scheduledAt, 2147483646);
    assert.equal((await read(thread)).topic, '3');
    assert.equal((await read(search)).exactMatches, 1);
    assert.equal((await read(request)).message, '7');
    assert.equal(
      (await read({ ...request, operation: 'pin', write: true })).pinned,
      true
    );
    assert.equal((await read(react, { availableFree: true })).chosen, true);
    const edit = { ...request, operation: 'edit', write: true, text: 'hello' };
    assert.equal((await read(edit)).sender, '1');
    const send = { ...edit, operation: 'send', message: undefined };
    assert.equal(
      (await read(send, { sent: { key: 'key', message: '7' } })).message,
      '7'
    );
    const reply = await read(
      { ...edit, operation: 'reply', topic: '3' },
      { sent: { key: 'key', message: '8' } }
    );
    assert.equal(reply.replyTo, '7');
    assert.equal(reply.replyPeer, '-1007');
  });
});

function reader(row, result, account = me) {
  const client = {
    getMe: async () => account,
    getMessages: async () => [row],
    invoke: async () => result,
  };
  return (input, hints) => readWebEvidence(client, input, signal, hints);
}

it('requires one scheduled item from the exact account and queue', async () => {
  for (const patch of [
    { id: 8 },
    { out: false },
    { peer_id: { ...peer, chat_id: 1008n } },
    { from_id: { _: 'peerUser', user_id: 2n } },
    { date: 0 },
    { date: 2147483648 },
    { date: '20' },
    { _: 'messageService' },
    {
      reply_to: {
        _: 'messageReplyHeader',
        forum_topic: true,
        reply_to_msg_id: 3,
      },
    },
    { reply_to: null },
  ]) {
    assert.equal(
      await reader(message, page([{ ...message, ...patch }]))(schedule),
      undefined
    );
  }
  for (const result of [
    page([]),
    page([message, message]),
    { ...page([message]), _: 'messages.messagesNotModified' },
  ]) {
    assert.equal(await reader(message, result)(schedule), undefined);
  }
});

it('rejects mismatched accounts, targets, incomplete folder reads and late completions', async () => {
  for (const patch of [
    { id: 2n },
    { bot: true },
    { self: false },
    { deleted: true },
  ]) {
    assert.equal(
      await reader(message, undefined, { ...me, ...patch })(request),
      undefined
    );
  }
  for (const dialogs of [
    [],
    [dialog, dialog],
    [{ ...dialog, folder_id: 2 }],
    [{ ...dialog, peer: { _: 'peerUser', user_id: 1007n } }],
  ]) {
    assert.equal(
      await reader(message, { _: 'messages.peerDialogs', dialogs })(archive),
      undefined
    );
  }
  const main = {
    _: 'messages.peerDialogs',
    dialogs: [{ ...dialog, folder_id: undefined }],
  };
  assert.equal(
    (await reader(message, main)({ ...archive, operation: 'unarchive' }))
      .archived,
    false
  );
  await assert.rejects(
    reader({ ...message, peer_id: { _: 'peerChat', chat_id: 2n } })(request),
    { type: 'MESSAGE_MISMATCH' }
  );
  const controller = new globalThis.AbortController();
  await assert.rejects(
    readWebEvidence(
      {
        getMe() {
          controller.abort();
          return me;
        },
      },
      request,
      controller.signal
    ),
    { name: 'AbortError' }
  );
});

it('requires one exact direct or nested reply under the requested root', async () => {
  const nested = {
    ...direct,
    reply_to: { ...direct.reply_to, reply_to_msg_id: 5, reply_to_top_id: 3 },
  };
  for (const row of [direct, nested]) {
    assert.equal((await reader(null, page([row]))(thread)).message, '7');
  }
  for (const rows of [
    [],
    [direct, direct],
    [message],
    [{ ...direct, id: 6 }],
    [{ ...direct, peer_id: { _: 'peerUser', user_id: 1007n } }],
    ...[
      { reply_to_top_id: 4 },
      { reply_to_msg_id: 4 },
      { reply_to_peer_id: { _: 'peerChat', chat_id: 5n } },
      { reply_to_scheduled: true },
    ].map((patch) => [
      { ...direct, reply_to: { ...direct.reply_to, ...patch } },
    ]),
  ]) {
    assert.equal(await reader(null, page(rows))(thread), undefined);
  }
});
it('requires complete search pages, exact reaction counts and explicit post correlation', async () => {
  for (const result of [
    page([message, message]),
    { ...page([message]), _: 'messages.messagesSlice', count: 2 },
    { ...page([message]), inexact: true },
    page([{ ...message, id: '7' }]),
  ]) {
    assert.equal(await reader(message, result)(search), undefined);
  }
  for (const patch of [
    { min: true },
    { reactions_as_tags: true },
    { results: [reaction, reaction] },
    { results: [null] },
    { results: [{ ...reaction, chosen_order: -1 }] },
  ]) {
    const reactions = {
      _: 'messageReactions',
      min: false,
      reactions_as_tags: false,
      results: [reaction],
      ...patch,
    };
    assert.equal(await reader({ ...message, reactions })(react), undefined);
  }
  assert.equal(
    (await reader(message)({ ...react, operation: 'unreact' })).chosen,
    false
  );
  assert.equal(
    (
      await reader({ ...message, pinned: false })({
        ...request,
        operation: 'unpin',
        write: true,
      })
    ).pinned,
    false
  );
  const reply = {
    ...request,
    operation: 'reply',
    write: true,
    topic: '3',
    text: 'hello',
  };
  const sent = { key: 'key', message: '8' };
  const header = {
    _: 'messageReplyHeader',
    reply_to_msg_id: 7,
    reply_to_top_id: 3,
  };
  for (const patch of [
    { reply_to_top_id: 4 },
    { reply_to_peer_id: { _: 'peerChat', chat_id: 1n } },
    { reply_to_scheduled: true },
  ]) {
    const row = { ...message, id: 8, reply_to: { ...header, ...patch } };
    assert.equal(await reader(row)(reply, { sent }), undefined);
  }
  const row = { ...message, id: 8, reply_to: header };
  assert.equal(await reader(row)(reply), undefined);
  assert.equal(
    await reader(row)(reply, { sent: { ...sent, key: 'other' } }),
    undefined
  );
  for (const from_id of [
    { _: 'peerUser', user_id: 2n },
    { ...message.from_id, userId: 2n },
    { ...message.from_id, channel_id: 1n },
  ]) {
    assert.equal(await reader({ ...row, from_id })(reply, { sent }), undefined);
  }
});
