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

check(
  'answerGuestQuery',
  { guest_query_id: 'guest', result },
  { inline_message_id: 'ref' },
  { inline_message_id: '' },
  { inline_message_id: null }
);
check(
  'uploadStickerFile',
  { user_id: 1, sticker: 'sample', sticker_format: 'static' },
  { file_id: 'id', file_unique_id: 'unique' },
  { file_id: '' },
  { file_unique_id: false }
);
check(
  'getUniqueGift',
  { name: 'Fixture-1' },
  { name: 'Fixture-1', gift_id: '123', base_name: 'Fixture', number: 1 },
  { name: 'Fixture-2' },
  { number: false }
);
check(
  'getStickerSet',
  { name: 'fixture' },
  {
    name: 'fixture',
    title: 'Sticker',
    sticker_type: 'regular',
    stickers: [{}],
  },
  { name: '' },
  { stickers: [false] }
);
check(
  'getWebhookInfo',
  {},
  { url: '', has_custom_certificate: false, pending_update_count: 0 },
  { url: null },
  { pending_update_count: -1 },
  { pending_update_count: null },
  { has_custom_certificate: 0 }
);
const user = { user_id: 1 };
check(
  'getUserProfilePhotos',
  user,
  { total_count: 1, photos: [[{ file_id: 'id' }]] },
  { photos: [{}] },
  { photos: [[null]] },
  { total_count: true }
);
check(
  'getUserProfileAudios',
  user,
  { total_count: 0, audios: [] },
  { total_count: -1 },
  { audios: null }
);
check(
  'getManagedBotAccessSettings',
  user,
  { is_access_restricted: false },
  { is_access_restricted: null }
);
for (const [name, key] of [
  ['getMyName', 'name'],
  ['getMyDescription', 'description'],
  ['getMyShortDescription', 'short_description'],
]) {
  check(name, {}, { [key]: '' }, { [key]: false }, { [key]: null });
}
check('getChatMenuButton', {}, { type: 'default' }, { type: '' }, { type: 1 });
const rights = {
  is_anonymous: false,
  can_manage_chat: true,
  can_delete_messages: true,
  can_manage_video_chats: false,
  can_restrict_members: false,
  can_promote_members: false,
  can_change_info: false,
  can_invite_users: true,
  can_post_stories: false,
  can_edit_stories: false,
  can_delete_stories: false,
  can_send_welcome_messages: false,
};
check(
  'getMyDefaultAdministratorRights',
  {},
  rights,
  { can_manage_chat: 'false' },
  { can_delete_messages: null }
);
for (const [name, params] of [
  ['getMyStarBalance', {}],
  ['getBusinessAccountStarBalance', business],
]) {
  check(
    name,
    params,
    { amount: 0 },
    { amount: false },
    { amount: null },
    { amount: '1' }
  );
}
for (const [name, params] of [
  ['getBusinessAccountGifts', business],
  ['getChatGifts', chat],
  ['getUserGifts', user],
]) {
  check(
    name,
    params,
    { total_count: 0, gifts: [] },
    { total_count: null },
    { gifts: [null] }
  );
}
for (const [name, params, key] of [
  ['getChatShareThemeBackdrops', {}, 'backdrops'],
  ['getUserChatBoosts', { ...chat, ...user }, 'boosts'],
  ['getAvailableGifts', {}, 'gifts'],
  ['getStarTransactions', {}, 'transactions'],
]) {
  check(name, params, { [key]: [] }, { [key]: {} }, { [key]: [null] });
}

const invoice = {
  title: 'Item',
  description: 'Fixture',
  payload: 'fixture',
  currency: 'XTR',
  prices: [{ label: 'Item', amount: 1 }],
};
for (const [name, params, value] of [
  ['exportChatInviteLink', chat, link.invite_link],
  ['getManagedBotToken', user, 'opaque'],
  ['replaceManagedBotToken', user, 'opaque'],
  ['createInvoiceLink', invoice, 'https://t.me/$fixture'],
  ['getChatMemberCount', chat, 0],
]) {
  cases.push(
    [name, params, value, 'ok'],
    [name, params, value === 0 ? -1 : '', 'uncertain']
  );
}
const web = { web_app_query_id: 'ref', result };
check(
  'answerWebAppQuery',
  web,
  {},
  { inline_message_id: null },
  { inline_message_id: '' }
);
cases.push(['answerWebAppQuery', web, { inline_message_id: 'ref' }, 'ok']);

function list(name, params, item, ...changes) {
  cases.push([name, params, [item], 'ok'], [name, params, [], 'ok']);
  for (const change of changes) {
    cases.push([name, params, [item, { ...item, ...change }], 'uncertain']);
  }
}
list(
  'getUpdates',
  {},
  { update_id: 1 },
  { update_id: -1 },
  { update_id: true },
  { update_id: undefined }
);
const player = { id: 1, is_bot: false, first_name: 'Test' };
list(
  'getChatAdministrators',
  chat,
  { user: player, status: 'creator', is_anonymous: false },
  { user: {} },
  { status: '' }
);
list(
  'getUserPersonalChatMessages',
  { ...user, limit: 2 },
  { message_id: 1, date: 1, chat: story.chat },
  { message_id: 0 },
  { chat: { id: 0 } }
);
const sticker = {
  file_id: 'id',
  file_unique_id: 'unique',
  type: 'custom_emoji',
  width: 100,
  height: 100,
  is_animated: false,
  is_video: false,
};
for (const [name, params] of [
  ['getForumTopicIconStickers', {}],
  ['getCustomEmojiStickers', { custom_emoji_ids: ['1'] }],
]) {
  list(name, params, sticker, { file_unique_id: '' }, { file_id: null });
}
list(
  'getMyCommands',
  {},
  { command: 'start', description: 'Begin' },
  { command: '' },
  { description: null }
);
list(
  'getGameHighScores',
  { ...user, inline_message_id: 'ref' },
  { user: player, position: 1, score: 0 },
  { user: null },
  { position: 0 },
  { score: false }
);
