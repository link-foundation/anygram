import { TelegramError } from './errors.js';
import { serverMessageId } from './portable.js';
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

export function checkSentMessage(message, params) {
  checkMessageRoute(message, params);
  if (
    typeof message.text !== 'string' ||
    (!params.parse_mode && message.text !== params.text)
  ) {
    throw new TelegramError('Unexpected sent message', {
      type: 'INVALID_RESPONSE',
    });
  }
}
