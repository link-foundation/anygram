import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { TelegramBot } from '../../src/index.js';

const sourcePath = new globalThis.URL(
  '../../docs/case-studies/issue-1/data/community-posts-index.js',
  import.meta.url
);

export function communityStore() {
  return {
    value: '',
    writes: [],
    async load() {
      return this.value;
    },
    async save(value) {
      this.writes.push(value);
      this.value = value;
    },
  };
}

export async function communityFixture({
  migrated = true,
  store = communityStore(),
  search = async () => [{ id: 5, message: 'old\n\n@user_1' }],
  onCall,
  ...options
} = {}) {
  const calls = [],
    searches = [];
  let clock = 1000000000,
    update = 0,
    message = 100;
  const transport = {
    async callApi(method, params = {}, settings) {
      calls.push({
        method,
        params: globalThis.structuredClone(params),
        settings,
      });
      const override = await onCall?.(method, params, settings);
      if (override !== undefined) {
        return override;
      }
      if (method === 'getMe') {
        return { id: 99, username: 'community_fixture_bot', is_bot: true };
      }
      if (method === 'getChat') {
        return {
          id: -1000000000007,
          type: 'channel',
          username: 'community_posts',
        };
      }
      if (method === 'getChatMember') {
        return { status: 'administrator', can_post_messages: true };
      }
      return method === 'sendMessage'
        ? {
            message_id: ++message,
            chat: {
              id: -1000000000007,
              type: 'channel',
              username: 'community_posts',
            },
            text: params.text,
          }
        : true;
    },
  };
  const account = {
    async searchMessages(...args) {
      searches.push(args);
      return (await search(...args)).map((row) => ({
        peer_id: { _: 'peerChannel', channel_id: 7n },
        ...row,
      }));
    },
  };
  let bot, app;
  if (migrated) {
    const { createCommunityPosts } =
      await import('../../examples/community-posts.js');
    bot = new TelegramBot('community:fixture', {
      durability: false,
      api: transport,
    });
    app = await createCommunityPosts({
      bot,
      account,
      store,
      now: () => clock,
      ownerOf: legacyOwner,
      ...options,
    });
  } else {
    const source = readFileSync(sourcePath);
    if (
      source.length !== 3898 ||
      createHash('sha256').update(source).digest('hex') !==
        '31f085fd3efdf7007f377c5d246a068e309f1ba02036b15ad5e84ef15b9a6224'
    ) {
      throw new Error('Pinned community source changed');
    }
    const OriginalBot = class extends TelegramBot {
      constructor(token) {
        super(token, { durability: false, api: transport });
      }
    };
    bot = new Function('require', 'Date', `${source}\nreturn bot;`)(
      (name) =>
        name === 'node-telegram-bot-api'
          ? OriginalBot
          : { readFileSync: () => 'community:fixture' },
      { now: () => clock }
    );
    // Isolate the original deletion ordering after accounting for its absent
    // Bot API search method. The migrated application must use account search.
    bot.searchPublicChatMessages = async () => ({
      messages: [{ message_id: 5, text: 'old\n\n@user_1' }],
    });
  }
  const user = (id) => ({ id, username: `user_${id}` });
  const chat = (id) => ({ id: 1000 + id, type: 'private' });
  return {
    bot,
    app,
    calls,
    searches,
    store,
    options,
    now: () => clock,
    advance: (ms) => (clock += ms),
    posts: () =>
      calls.filter(
        (c) =>
          ['sendMessage', 'deleteMessage'].includes(c.method) &&
          c.params.chat_id === (migrated ? -1000000000007 : '@community_posts')
      ),
    update: (value) => bot.processUpdate({ update_id: ++update, ...value }),
    callback: (id, action = 'post_message') =>
      bot.processUpdate({
        update_id: ++update,
        callback_query: {
          id: `callback_${update}`,
          from: user(id),
          message: { message_id: 1, chat: chat(id) },
          data: action,
        },
      }),
    text: (id, text, chatId = 1000 + id) =>
      bot.processUpdate({
        update_id: ++update,
        message: {
          message_id: update,
          from: user(id),
          chat: { id: chatId },
          text,
        },
      }),
  };
}

// Fixture for the operator's verified pre-migration posting receipts.
export function legacyOwner(channel, id) {
  if (channel === '@community_posts' && [5, 100].includes(id)) {
    return 1;
  }
}
