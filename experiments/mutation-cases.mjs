// Regenerate the synthetic, token-free Bot API mutation evidence.
export const cases = [];
function check(name, params, result, ...changes) {
  cases.push([name, params, result, 'ok']);
  for (const change of changes) {
    cases.push([name, params, { ...result, ...change }, 'uncertain']);
  }
}
const chat = { chat_id: -1001234567890 };
const link = { invite_link: 'https://t.me/+fixture' };
const invite = {
  ...link,
  creator: { id: 1, is_bot: true, first_name: 'Bot' },
  creates_join_request: false,
  is_primary: false,
  is_revoked: false,
};
const revoked = { is_revoked: true };
const other = { invite_link: 'https://t.me/+other' };
const plan = { subscription_price: 12, subscription_period: 2592000 };
check(
  'createChatInviteLink',
  chat,
  invite,
  revoked,
  { invite_link: '' },
  { is_primary: true }
);
check('editChatInviteLink', { ...chat, ...link }, invite, other, revoked, {
  is_primary: true,
});
check(
  'createChatSubscriptionInviteLink',
  { ...chat, ...plan },
  { ...invite, ...plan },
  { invite_link: '' },
  { is_primary: true },
  { subscription_period: 1 },
  { subscription_price: 13 },
  revoked
);
check(
  'editChatSubscriptionInviteLink',
  { ...chat, ...link },
  { ...invite, ...plan },
  other,
  revoked
);
check(
  'revokeChatInviteLink',
  { ...chat, ...link },
  { ...invite, ...revoked, is_primary: true },
  other,
  { is_revoked: false },
  { is_revoked: 1 }
);
const topic = { name: 'Fixture 💬' };
check(
  'createForumTopic',
  { ...chat, ...topic },
  { ...topic, message_thread_id: 7, icon_color: 7322096 },
  { name: 'Wrong' },
  { message_thread_id: 0 },
  { message_thread_id: true }
);
const business = { business_connection_id: 'fixture' };
const post = { ...business, active_period: 86400 };
const content = { type: 'photo', photo: 'file' };
const story = { chat: { id: 1, type: 'private' }, id: 7 };
check('postStory', { ...post, content }, story, { id: 0 }, { chat: {} });
check(
  'repostStory',
  { ...post, from_chat_id: 2, from_story_id: 4 },
  story,
  { id: true },
  { chat: { id: 0 } }
);
check(
  'editStory',
  { ...business, story_id: 7, content },
  story,
  { id: 8 },
  { chat: { id: 4503599627370496 } },
  { id: '7' }
);
check(
  'stopPoll',
  { ...chat, message_id: 7 },
  { id: 'opaque', is_closed: true },
  { is_closed: false },
  { id: '' }
);
const result = { type: 'game', id: '1', game_short_name: 'game' };
check(
  'savePreparedInlineMessage',
  { user_id: 1, result },
  { id: 'opaque', expiration_date: 1800000000 },
  { expiration_date: 0 },
  { id: '' }
);
check(
  'savePreparedKeyboardButton',
  { user_id: 1, button: { text: 'yes' } },
  { id: 'opaque' },
  { id: '' },
  { id: 1 }
);
