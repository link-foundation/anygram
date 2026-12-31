import { TelegramError } from './errors.js';
import { serverMessageId, validEditTarget } from './portable.js';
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

function matchesPeer(peer, id) {
  if (!Number.isSafeInteger(peer?.id) || !peer.id) {
    return false;
  }
  if (typeof id === 'string' && id.startsWith('@')) {
    return (
      typeof peer.username === 'string' &&
      peer.username.toLowerCase() === id.slice(1).toLowerCase()
    );
  }
  return String(peer.id) === String(id);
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
    !matchesRoute(message, params)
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
