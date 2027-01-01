import { TelegramError } from './errors.js';
import {
  serverMessageId,
  validBotId,
  validReplyTarget,
  validEditTarget,
  validMessageBatchSize,
} from './portable.js';
import { botTextParams } from './formatting.js';

// The Bot API ignores chat_id on ephemeral replies addressed by callback.
export function addressedSend(params) {
  const ephemeral = params.ephemeral_message_parameters;
  if (
    typeof ephemeral?.callback_query_id === 'string' &&
    ephemeral.callback_query_id &&
    (ephemeral.receiver_user_id ?? null) === null
  ) {
    return;
  }
  if ((params.chat_id ?? null) === null) {
    throw new TypeError('Missing Bot API parameter chat_id');
  }
  return botTextParams(params);
}

export function matchesPeer(peer, id, aliases = false) {
  if (!Number.isSafeInteger(peer?.id) || !validBotId(Math.abs(peer.id))) {
    return false;
  }
  if (typeof id === 'string' && id.startsWith('@')) {
    const target = id.slice(1).toLowerCase();
    const matches = (name) =>
      typeof name === 'string' && name.toLowerCase() === target;
    return (
      target.length > 0 &&
      (matches(peer.username) ||
        (aliases &&
          Array.isArray(peer.active_usernames) &&
          peer.active_usernames.some(matches)))
    );
  }
  return peer.id === id || String(peer.id) === id;
}

// Telegram reports replies across chats or threads as ExternalReplyInfo.
// Without both the original peer and ID the requested reply is unproven.
function matchesReply(message, reply) {
  if ((reply ?? null) === null) {
    return true;
  }
  const local = message.reply_to_message;
  const external = message.external_reply;
  const original = local ?? external;
  if (!validId(reply.message_id)) {
    return false;
  }
  if ((original ?? null) === null) {
    return reply.allow_sending_without_reply === true;
  }
  const same = original.chat?.id === message.chat.id;
  return (
    localReplyMatches(message, local, external, same) &&
    matchesPeer(original.chat, reply.chat_id ?? message.chat.id) &&
    validReplyTarget(
      reply.message_id,
      original.message_id,
      message.message_id,
      Number(same)
    ) &&
    matchesReplyDetail(message, reply)
  );
}

function matchesReplyDetail(message, reply) {
  return (
    (reply.checklist_task_id ?? null) ===
      (message.reply_to_checklist_task_id ?? null) &&
    (reply.poll_option_id ?? null) === (message.reply_to_poll_option_id ?? null)
  );
}

function localReplyMatches(message, local, external, same) {
  return (
    (local ?? null) === null ||
    ((external ?? null) === null &&
      same &&
      ((local.message_thread_id ?? null) === null ||
        local.message_thread_id === message.message_thread_id))
  );
}

function matchesRoute(message, params) {
  return (
    (message.business_connection_id ?? null) ===
      (params.business_connection_id ?? null) &&
    (message.message_thread_id ?? null) ===
      (params.message_thread_id ?? null) &&
    (message.direct_messages_topic?.topic_id ?? null) ===
      (params.direct_messages_topic_id ?? null)
  );
}

export function checkMessageRoute(message, params) {
  if (
    !matchesPeer(message?.chat, params.chat_id) ||
    !Number.isSafeInteger(message.message_id) ||
    !serverMessageId(message.message_id) ||
    !matchesRoute(message, params) ||
    !matchesReply(message, params.reply_parameters)
  ) {
    throw new TelegramError('Unexpected message destination', {
      type: 'INVALID_RESPONSE',
    });
  }
}

export function checkSentMessage(message, params, text = true) {
  checkMessageRoute(message, params);
  if (
    text
      ? typeof message.text !== 'string' ||
        (!params.parse_mode && message.text !== params.text)
      : !matchesContent(message, params, ['caption'])
  ) {
    throw new TelegramError('Unexpected sent message', {
      type: 'INVALID_RESPONSE',
    });
  }
}

export function checkAlbum(messages, params) {
  const group = messages[0]?.media_group_id;
  const ids = new Set();
  if (
    messages.length !== params.media.length ||
    typeof group !== 'string' ||
    !group
  ) {
    throw new TelegramError('Incomplete media group', {
      type: 'INVALID_RESPONSE',
    });
  }
  for (const [index, item] of messages.entries()) {
    checkMessageRoute(item, params);
    if (
      ids.has(item.message_id) ||
      item.media_group_id !== group ||
      !matchesContent(item, botTextParams(params.media[index]), ['caption'])
    ) {
      throw new TelegramError('Unexpected media group item', {
        type: 'INVALID_RESPONSE',
      });
    }
    ids.add(item.message_id);
  }
}

// A chat edit has a message ID. Inline edits carry only the opaque inline ID.
export function editTarget(params) {
  const id = params.message_id;
  const key = params.inline_message_id;
  const inline = (key ?? null) !== null;
  if (
    (inline && (typeof key !== 'string' || !key)) ||
    ((id ?? null) !== null && (!Number.isSafeInteger(id) || !id)) ||
    !validEditTarget(
      Number(inline),
      Number((params.chat_id ?? null) !== null),
      id ?? 0
    )
  ) {
    throw new TypeError('Expected exactly one Bot API edit target');
  }
  return inline ? 1 : 4;
}

export function checkEdit(message, params) {
  if (
    !matchesPeer(message.chat, params.chat_id) ||
    message.message_id !== params.message_id ||
    (message.business_connection_id ?? null) !==
      (params.business_connection_id ?? null) ||
    !matchesContent(message, params, ['text', 'caption'])
  ) {
    throw new TelegramError('Unexpected edited message', {
      type: 'INVALID_RESPONSE',
    });
  }
}

function matchesContent(message, params, keys) {
  for (const key of keys) {
    if (
      (params[key] ?? null) !== null &&
      !params.parse_mode &&
      (message[key] ?? '') !== params[key]
    ) {
      return false;
    }
  }
  return true;
}

const validId = (id) => Number.isInteger(id) && serverMessageId(id);

export function transferCount(name, params) {
  if (name === 'copyMessage' || name === 'forwardMessage') {
    if (!validId(params.message_id)) {
      throw new TypeError('Invalid source message ID');
    }
    return 1;
  }
  if (name !== 'copyMessages' && name !== 'forwardMessages') {
    return 0;
  }
  const ids = params.message_ids;
  if (!Array.isArray(ids) || !validMessageBatchSize(ids.length)) {
    throw new TypeError('Expected one to 100 source messages');
  }
  let previous = 0;
  for (const id of ids) {
    if (!validId(id) || id <= previous) {
      throw new TypeError('Expected increasing source message IDs');
    }
    previous = id;
  }
  return ids.length;
}

// Telegram can skip inputs or return zero for a scheduled message.
export function completeTransfer(result, expected) {
  const items = Array.isArray(result) ? result : [result];
  if (items.length !== expected) {
    return false;
  }
  const ids = items.map((item) => item.message_id);
  return ids.every(validId) && new Set(ids).size === expected;
}
