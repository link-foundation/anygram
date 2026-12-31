import { checkMessageRoute, checkSentMessage } from '../bot-destination.js';
import { TelegramError } from '../errors.js';

function requireReceipt(valid) {
  if (!valid) {
    throw new TelegramError('Unconfirmed bot operation', {
      type: 'INVALID_RESPONSE',
    });
  }
}

function checkReply(result, target) {
  const original = result.reply_to_message;
  requireReceipt(
    original?.message_id === target &&
      original.chat?.id === result.chat.id &&
      result.message_id !== target &&
      !result.external_reply
  );
}

export function botReceipt({ command, chat, text, message }, result) {
  const params = { chat_id: chat, text };
  if (command === 'delete') {
    requireReceipt(result === true);
  } else if (command === 'upload') {
    checkMessageRoute(result, params);
    const file = result.document;
    requireReceipt(
      typeof file?.file_id === 'string' &&
        file.file_id &&
        typeof file.file_unique_id === 'string' &&
        file.file_unique_id
    );
  } else if (['send', 'reply', 'edit'].includes(command)) {
    checkSentMessage(result, params);
    if (command === 'edit') {
      requireReceipt(result.message_id === message);
    } else if (command === 'reply') {
      checkReply(result, message);
    } else {
      requireReceipt(!result.reply_to_message && !result.external_reply);
    }
  }
  return result;
}
