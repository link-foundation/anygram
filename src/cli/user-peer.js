import { forumReply, forumTopic } from '../account-topic.js';
import { outputRows } from './stream.js';
import { downloadMessage } from './download.js';
import { randomId } from '../random.js';
import { serverMessageId } from '../portable.js';
import { samePeer } from '../account-message-id.js';
import {
  requireMatch,
  checkLookup,
  resolve,
  identity,
  matchesMessage,
  readMessage,
} from '../account-target.js';

function attachment(row) {
  const media = row.media;
  const file =
    media?._ === 'messageMediaDocument' && media.document?._ === 'document'
      ? media.document
      : media?._ === 'messageMediaPhoto' && media.photo?._ === 'photo'
        ? media.photo
        : undefined;
  requireMatch(typeof file?.id === 'bigint' && file.id !== 0n);
  return file;
}

function checkAuthor(row, o) {
  if (o.command === 'edit') {
    requireMatch(
      forumTopic(row) === o.topic &&
        (o.author === undefined
          ? row.from_id === undefined
          : samePeer(row.from_id, o.author))
    );
  } else if (row.from_id !== undefined) {
    requireMatch(
      row.from_id?._ === 'peerUser' && samePeer(row.from_id, o.author)
    );
  }
}

function checkContent(row, peer, o) {
  requireMatch(row._ === 'message');
  checkAuthor(row, o);
  if (o.command === 'upload') {
    requireMatch(row.out === true && !row.reply_to);
    attachment(row);
    return;
  }
  requireMatch(row.message === o.text);
  if (o.command === 'edit') {
    return;
  }
  requireMatch(row.out === true);
  const reply = row.reply_to;
  if (o.command === 'reply') {
    requireMatch(
      row.id !== o.message &&
        !reply?.reply_to_scheduled &&
        forumTopic(row) === o.topic &&
        reply?._ === 'messageReplyHeader' &&
        reply.reply_to_msg_id === o.message &&
        (reply.reply_to_peer_id === undefined ||
          samePeer(reply.reply_to_peer_id, peer))
    );
  } else {
    requireMatch(!reply);
  }
}

function updateList(result) {
  if (result?._ === 'updateShort') {
    return [result.update];
  }
  requireMatch(
    ['updates', 'updatesCombined'].includes(result?._) &&
      Array.isArray(result.updates)
  );
  return result.updates;
}

async function confirmWrite(client, o, peer, result, signal) {
  const edit = o.command === 'edit';
  let id = o.message;
  let messages = [];
  if (!edit && result?._ === 'updateShortSentMessage') {
    requireMatch(result.out === true);
    id = result.id;
  } else {
    const updates = updateList(result);
    if (!edit) {
      const mappings = updates.filter((u) => u?._ === 'updateMessageID');
      requireMatch(
        mappings.length === 1 && mappings[0].random_id === o.randomId
      );
      id = mappings[0].id;
    }
    const kinds = edit
      ? ['updateEditMessage', 'updateEditChannelMessage']
      : ['updateNewMessage', 'updateNewChannelMessage'];
    messages = updates
      .filter((u) => kinds.includes(u?._) && u.message?.id === id)
      .map((u) => u.message);
  }
  requireMatch(
    Number.isSafeInteger(id) &&
      serverMessageId(id) &&
      messages.length <= 1 &&
      (!edit || messages.length === 1)
  );
  // A short receipt lacks the destination. Read the server message once,
  // without resubmitting the write or synthesizing any evidence locally.
  const row =
    messages[0] ?? (await readMessage(client, o.chat, peer, id, signal));
  requireMatch(matchesMessage(row, peer, id));
  checkContent(row, peer, o);
}

function checkHistoryRow(row, peer) {
  requireMatch(Number.isSafeInteger(row?.id) && serverMessageId(row.id));
  if (row._ === 'messageEmpty') {
    requireMatch(row.peer_id === undefined || samePeer(row.peer_id, peer));
  } else {
    requireMatch(matchesMessage(row, peer, row.id));
  }
}

async function history(client, o, chat, peer, signal) {
  if (o.stream) {
    const rows = client.iterMessages(chat, {
      signal,
      limit: o.limit,
      pageSize: 16,
      untilEmpty: true,
    });
    return outputRows(rows, o, signal, (row) => checkHistoryRow(row, peer));
  }
  const result = await client.getMessages(chat, { signal, limit: o.limit });
  signal.throwIfAborted();
  requireMatch(Array.isArray(result) && result.length <= o.limit);
  for (const row of result) {
    checkHistoryRow(row, peer);
  }
  return result;
}

function userRequest(o, chat, original, me, sending) {
  const topic = o.command === 'delete' ? undefined : forumTopic(original);
  return {
    ...o,
    chat,
    topic,
    author:
      o.command === 'edit'
        ? original.from_id
        : { _: 'peerUser', user_id: me.id },
    replyTo: o.command === 'reply' ? forumReply(o.message, topic) : undefined,
    randomId: sending ? randomId() : undefined,
  };
}

export async function userAction(client, o, me, signal, act) {
  const chat = await resolve(client, o.chat, me, signal);
  const peer = identity(chat, me);
  signal.throwIfAborted();
  if (o.command === 'history') {
    return history(client, o, chat, peer, signal);
  }
  if (o.command === 'download') {
    return downloadMessage(client, o.output, signal, async () => {
      const row = await readMessage(client, chat, peer, o.message, signal);
      requireMatch(
        row._ === 'message' &&
          !row.noforwards &&
          !row.ttl_period &&
          !row.media?.ttl_seconds
      );
      return attachment(row);
    });
  }
  let original;
  if (['reply', 'edit', 'delete'].includes(o.command)) {
    // messages.getMessages and messages.deleteMessages can both address
    // account-wide IDs without sending the selected peer to Telegram.
    original = await readMessage(client, chat, peer, o.message, signal);
  }
  signal.throwIfAborted();
  const sending = ['send', 'reply', 'upload'].includes(o.command);
  const request = userRequest(o, chat, original, me, sending);
  const result = await act(client, request, signal);
  signal.throwIfAborted();
  if (o.command === 'lookup') {
    checkLookup(result, peer, o.chat);
  }
  if (sending || o.command === 'edit') {
    await confirmWrite(client, request, peer, result, signal);
  }
  if (o.command === 'delete') {
    requireMatch(
      result?._ === 'messages.affectedMessages' &&
        Number.isSafeInteger(result.pts) &&
        result.pts >= 0 &&
        Number.isSafeInteger(result.pts_count) &&
        result.pts_count > 0
    );
  }
  return result;
}
