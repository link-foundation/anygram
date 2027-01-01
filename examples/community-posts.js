import { FileSessionStore } from '../src/storage.js';
import { createRequestScope } from '../src/http.js';
import { abortable } from '../src/cancellation.js';
import {
  CommunityState,
  callbackId,
  destination,
  prompts,
  sameTopic,
  withPrompts,
  usernamePattern,
  messageId,
} from './community-posts-state.js';
import { findCommunityPost } from './community-posts-search.js';

const day = 24 * 60 * 60 * 1000;
const actions = new Map([
  ['post_message', 'post'],
  ['lift_message', 'lift'],
]);
const userId = (value) => Number.isSafeInteger(value) && value > 0;

const sentAt = (date) =>
  date instanceof Date ? date.getTime() : Number(date) * 1000;
const rejected = (error) =>
  !(
    error.httpStatus >= 500 ||
    error.cause?.httpStatus >= 500 ||
    error.response?.statusCode >= 500
  ) &&
  Number.isInteger(error.error_code) &&
  error.error_code >= 400 &&
  error.error_code < 500;
const menu = {
  inline_keyboard: [
    [{ text: 'Опубликовать сообщение', callback_data: 'post_message' }],
    [{ text: 'Поднять сообщение', callback_data: 'lift_message' }],
  ],
};

/** Complete community-posting flow using distinct bot and account transports. */
export class CommunityPosts {
  constructor({
    bot,
    account,
    ownerOf,
    channelUsername = 'community_posts',
    store = new FileSessionStore('.community-posts.json', {
      maxBytes: 4 * 1024 * 1024,
    }),
    now = Date.now,
    dailyLimit = day,
    promptLifetime = 10 * 60 * 1000,
    timeout = 30000,
    signal,
    onError,
    ...limits
  }) {
    if (
      typeof channelUsername !== 'string' ||
      !usernamePattern.test(channelUsername)
    ) {
      throw new TypeError('Invalid community channel username');
    }
    for (const value of [dailyLimit, promptLifetime, timeout]) {
      if (!Number.isSafeInteger(value) || value < 1) {
        throw new RangeError('Community deadlines must be positive integers');
      }
    }
    this.bot = bot;
    this.account = account;
    this.ownerOf = ownerOf;
    this.channel = `@${channelUsername}`;
    this.state = new CommunityState(store, {
      ...limits,
      channel: this.channel.toLowerCase(),
    });
    this.now = now;
    this.dailyLimit = dailyLimit;
    this.promptLifetime = promptLifetime;
    this.timeout = timeout;
    this.onError = onError;
    this.controller = new globalThis.AbortController();
    this.parent = signal;
    this.cancel = () => this.controller.abort(signal.reason);
    signal?.addEventListener('abort', this.cancel, { once: true });
    if (signal?.aborted) {
      this.cancel();
    }
    this.listeners = [];
    this.queue = Promise.resolve();
  }

  async init() {
    this.controller.signal.throwIfAborted();
    if (this.initialized) {
      throw new Error('Community application is already initialized');
    }
    this.initialized = true;
    await this.state.load();
    this.controller.signal.throwIfAborted();
    this.listen('callback_query', (query) => this.callback(query));
    this.listen('message', (message) => this.message(message));
    return this;
  }

  listen(event, handler) {
    const callback = (value) => {
      if (this.closed) {
        return;
      }
      const task = this.queue.then(() => {
        this.controller.signal.throwIfAborted();
        return handler(value);
      });
      const handled = this.onError ? task.catch(this.onError) : task;
      this.queue = handled.catch(() => {});
      return handled;
    };
    this.listeners.push({ event, callback });
    this.bot.on(event, callback);
  }

  async close() {
    this.closed = true;
    this.controller.abort();
    this.parent?.removeEventListener('abort', this.cancel);
    for (const { event, callback } of this.listeners) {
      this.bot.removeListener(event, callback);
    }
    this.listeners = [];
    await this.queue;
  }

  async scoped(work) {
    const scope = createRequestScope(
      {
        signal: this.controller.signal,
        timeout: this.timeout,
      },
      new Error('Community request timed out')
    );
    try {
      scope.signal.throwIfAborted();
      return await abortable(
        work({ signal: scope.signal, timeout: this.timeout }),
        scope.signal
      );
    } finally {
      scope.dispose();
    }
  }

  request(method, params) {
    return this.scoped((options) =>
      this.bot.api.callApi(method, params, options)
    );
  }

  tell({ chatId, threadId, directId }, text, options = {}) {
    return this.request('sendMessage', {
      ...options,
      chat_id: chatId,
      text,
      ...(directId === undefined ? {} : { direct_messages_topic_id: directId }),
      ...(threadId === undefined ? {} : { message_thread_id: threadId }),
    });
  }

  save(id, record) {
    return this.state.write(id, record, {
      retireBefore: this.now() - this.dailyLimit,
      promptBefore: this.now() - this.promptLifetime,
    });
  }

  matchesChannel(chat) {
    return (
      chat?.type === 'channel' &&
      typeof chat.username === 'string' &&
      `@${chat.username.toLowerCase()}` === this.channel.toLowerCase()
    );
  }

  async identity() {
    const me = await this.request('getMe', {});
    if (me?.is_bot !== true || !userId(me.id)) {
      throw new Error('Unexpected community bot');
    }
    return me;
  }

  async verifyChannel() {
    const me = await this.identity();
    const channel = await this.request('getChat', { chat_id: this.channel });
    if (!this.matchesChannel(channel)) {
      throw new Error('Unexpected community channel');
    }
    this.state.bind(channel.id);
    const member = await this.request('getChatMember', {
      chat_id: this.state.channelId,
      user_id: me.id,
    });
    if (
      (member?.user !== undefined && member.user?.id !== me.id) ||
      (member?.status !== 'creator' &&
        (member?.status !== 'administrator' ||
          member.can_post_messages !== true))
    ) {
      throw new Error('Channel posting permission is missing');
    }
  }

  async start(chat) {
    try {
      await this.verifyChannel();
    } catch (error) {
      this.controller.signal.throwIfAborted();
      await this.tell(
        chat,
        `Канал не найден или бот не является администратором. Добавьте бота в @${this.channel.slice(1)}.`
      );
      throw error;
    }
    return this.tell(chat, 'Выберите действие:', {
      reply_markup: menu,
    });
  }

  async callback(query) {
    await this.request('answerCallbackQuery', { callback_query_id: query.id });
    const action = actions.get(query.data);
    if (
      !action ||
      !userId(query.from?.id) ||
      query.from.is_bot ||
      !callbackId(query.id) ||
      !destination(query.message)
    ) {
      return;
    }
    return this.prepare(query, action);
  }

  async prepare(query, action) {
    const id = String(query.from.id),
      chat = destination(query.message);
    if (!usernamePattern.test(query.from.username ?? '')) {
      return this.tell(chat, 'Укажите публичное имя пользователя Telegram.');
    }
    const record = this.state.users[id] ?? {};
    const callbacks = (record.callbacks ?? []).filter(
      (entry) => this.now() - entry.at < this.dailyLimit
    );
    if (callbacks.some((entry) => entry.id === query.id)) {
      return;
    }
    if (record.pending && record.pending.phase !== 'prompt') {
      return this.recover(id, chat);
    }
    const field = action === 'post' ? 'postAt' : 'liftAt';
    if (
      record[field] !== undefined &&
      this.now() - record[field] < this.dailyLimit
    ) {
      return this.tell(
        chat,
        action === 'post'
          ? 'Вы можете опубликовать только одно сообщение в день.'
          : 'Вы можете поднять своё сообщение только раз в день.'
      );
    }
    await this.verifyChannel();
    const original =
      action === 'lift' ? await this.original(record, query.from) : undefined;
    if (action === 'lift' && !original) {
      return this.tell(chat, 'Ваше сообщение не найдено в канале.');
    }
    return this.prompt({
      id,
      chat,
      query,
      action,
      record,
      callbacks,
      original,
    });
  }

  async original(record, from) {
    const post = await this.search(record.postUsername ?? from.username, {
      matches: (message) =>
        record.postId === undefined || message.id === record.postId,
    });
    if (!post || record.postId !== undefined) {
      return post;
    }
    // Public usernames can change hands. Only a verified historical
    // receipt can link a pre-migration post to a numeric Telegram author.
    if (
      this.ownerOf &&
      (await this.scoped((options) =>
        this.ownerOf(this.channel, post.id, {
          ...options,
          channelId: this.state.channelId,
        })
      )) === from.id
    ) {
      return post;
    }
  }

  async prompt({ id, chat, query, action, record, callbacks, original }) {
    const others = prompts(record).filter(
      (entry) =>
        !sameTopic(entry, chat) &&
        this.now() - entry.createdAt < this.promptLifetime
    );
    if (callbacks.length >= 128 || others.length >= 16) {
      throw new RangeError('Community prompt or callback limit exceeded');
    }
    await this.save(
      id,
      withPrompts(
        {
          ...record,
          callbacks: [...callbacks, { id: query.id, at: this.now() }],
        },
        [
          {
            action,
            phase: 'prompt',
            ...chat,
            username: query.from.username,
            createdAt: this.now(),
            ...(original ? { oldId: original.id } : {}),
          },
          ...others,
        ]
      )
    );
    return this.tell(chat, 'Введите текст вашего сообщения:');
  }

  search(username, options) {
    return this.scoped((request) =>
      findCommunityPost(this.account, this.channel, username, {
        ...options,
        ...request,
        channelId: this.state.channelId,
      })
    );
  }

  async message(message) {
    const chat = destination(message);
    if (
      !userId(message.from?.id) ||
      message.sender_chat ||
      message.from.is_bot ||
      !chat
    ) {
      return;
    }
    const [, command, target] =
      /^\/(start|cancel|status)(?:@(\w+))?(?:\s|$)/.exec(message.text ?? '') ??
      [];
    if (
      target &&
      (await this.identity()).username?.toLowerCase() !== target.toLowerCase()
    ) {
      return;
    }
    return this.handleMessage(message, chat, command);
  }

  async handleMessage(message, chat, command) {
    if (command === 'start') {
      return this.start(chat);
    }
    const id = String(message.from.id),
      record = this.state.users[id];
    if (record?.pending && record.pending.phase !== 'prompt') {
      return this.recover(id, chat);
    }
    const active = prompts(record);
    const pending = active.find((entry) => sameTopic(entry, chat));
    if (!pending) {
      return;
    }
    if (
      command === 'cancel' ||
      message.from.username !== pending.username ||
      this.now() - pending.createdAt >= this.promptLifetime
    ) {
      await this.save(
        id,
        withPrompts(
          record,
          active.filter((entry) => entry !== pending)
        )
      );
      return this.tell(chat, 'Ввод сообщения отменён.');
    }
    if (command === 'status') {
      return this.tell(chat, 'Введите текст вашего сообщения или /cancel.');
    }
    return this.publish(id, message, pending);
  }

  async publish(id, message, pending) {
    const record = this.state.users[id];
    if (typeof message.text !== 'string' || message.text.startsWith('/')) {
      return this.tell(pending, 'Отправьте текст сообщения или /cancel.');
    }
    const text = `${message.text}\n\n@${pending.username}`;
    if (!message.text.trim() || text.length > 4096) {
      return this.tell(
        pending,
        'Сообщение пустое или превышает 4096 символов.'
      );
    }
    await this.verifyChannel();
    const publishing = {
      ...pending,
      phase: 'publishing',
      text,
      createdAt: this.now(),
    };
    await this.save(id, withPrompts(record, [publishing]));
    const sent = await this.deliver(id, record, publishing);
    if (
      !messageId(sent?.message_id) ||
      sent.message_id === pending.oldId ||
      sent.text !== text ||
      sent.chat?.id !== this.state.channelId ||
      !this.matchesChannel(sent.chat)
    ) {
      throw new Error('Community publication is unconfirmed');
    }
    return this.complete(id, sent.message_id);
  }

  async deliver(id, record, publishing) {
    let dispatched = false;
    try {
      return await this.scoped((options) => {
        dispatched = true;
        return this.bot.api.callApi(
          'sendMessage',
          {
            chat_id: this.state.channelId,
            text: publishing.text,
          },
          options
        );
      });
    } catch (error) {
      if (!dispatched || rejected(error)) {
        await this.save(id, record);
      }
      throw error;
    }
  }

  async complete(id, sentId) {
    const record = this.state.users[id],
      pending = record.pending;
    const { pending: ignored, ...rest } = record;
    void ignored;
    const next = {
      ...rest,
      postId: sentId,
      postUsername: pending.username,
      [pending.action === 'post' ? 'postAt' : 'liftAt']: this.now(),
    };
    if (pending.action === 'lift') {
      next.pending = { ...pending, phase: 'cleanup', newId: sentId };
    }
    await this.save(id, next);
    if (next.pending) {
      return this.cleanup(id);
    }
    return this.tell(pending, 'Ваше сообщение опубликовано!');
  }

  async cleanup(id) {
    const record = this.state.users[id],
      pending = record.pending;
    try {
      const deleted = await this.request('deleteMessage', {
        chat_id: this.state.channelId,
        message_id: pending.oldId,
      });
      if (deleted !== true) {
        throw new Error('Community deletion is unconfirmed');
      }
    } catch (error) {
      if (
        !/message to delete not found/i.test(error.description ?? error.message)
      ) {
        throw error;
      }
    }
    const { pending: ignored, ...rest } = record;
    void ignored;
    await this.save(id, rest);
    return this.tell(pending, 'Ваше сообщение поднято!');
  }

  async recover(id, chat) {
    const pending = this.state.users[id].pending;
    if (!sameTopic(pending, chat)) {
      return;
    }
    await this.verifyChannel();
    if (pending.phase === 'cleanup') {
      return this.cleanup(id);
    }
    const found = await this.search(pending.username, {
      unique: true,
      matches: (message) =>
        message.text === pending.text &&
        message.id !== pending.oldId &&
        sentAt(message.date) >= pending.createdAt - 1000,
    });
    if (found) {
      return this.complete(id, found.id);
    }
    return this.tell(
      chat,
      'Результат отправки пока неизвестен. Повторите /status позже; сообщение автоматически не отправляется повторно.'
    );
  }
}

export async function createCommunityPosts(options) {
  const app = new CommunityPosts(options);
  try {
    return await app.init();
  } catch (error) {
    await app.close();
    throw error;
  }
}
