// A sendMessage returns a Message. An ID by itself only models copyMessage.
export function message(p, message_id, sender = 123) {
  return {
    message_id,
    chat: { id: p.chat_id },
    ...(p.business_connection_id
      ? { sender_business_bot: { id: sender } }
      : { from: { id: sender } }),
    message_thread_id: p.message_thread_id,
    business_connection_id: p.business_connection_id,
    reply_to_message: p.reply_parameters,
    text: p.text,
  };
}
