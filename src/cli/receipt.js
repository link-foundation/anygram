import { checkMessageRoute, checkSentMessage } from '../bot-destination.js';
import { TelegramError } from '../errors.js';

function requireReceipt(valid) {
  if (!valid) {
    throw new TelegramError('Unconfirmed bot operation', {
      type: 'INVALID_RESPONSE',
    });
  }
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
    if (command === 'reply') {
      params.reply_parameters = { message_id: message };
    }
    checkSentMessage(result, params);
    if (command === 'edit') {
      requireReceipt(result.message_id === message);
    } else if (command === 'reply') {
      requireReceipt(result.reply_to_message && !result.external_reply);
    } else {
      requireReceipt(!result.reply_to_message && !result.external_reply);
    }
  }
  return result;
}
