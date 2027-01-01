import { accountMessageId } from './account-message-id.js';

// Telegram uses the replied-to ID itself on direct replies to the root.
// A discussion thread can also carry a top ID without being a forum topic.
export function forumTopic(message) {
  if (message?.action?._ === 'messageActionTopicCreate') {
    return accountMessageId(message.id);
  }
  const header = message?.reply_to ?? message?.replyTo;
  if ((header?.forum_topic ?? header?.forumTopic) === true) {
    return accountMessageId(
      header.reply_to_top_id ??
        header.replyToTopId ??
        header.reply_to_msg_id ??
        header.replyToMsgId
    );
  }
}

// https://core.telegram.org/api/forum#forum-topics
export function forumReply(id, topic) {
  return topic === undefined || topic === 1 || topic === id
    ? id
    : { _: 'inputReplyToMessage', reply_to_msg_id: id, top_msg_id: topic };
}
