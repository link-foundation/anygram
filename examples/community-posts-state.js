import { parseStoredJson } from '../src/json.js';
import { broadcastId } from '../src/telegram-id.js';
const phases = ['prompt', 'publishing', 'cleanup'];
export const usernamePattern = /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/;
export const messageId = (id) =>
  Number.isInteger(id) && id > 0 && id <= 2147483647;
const timestamp = (value) => Number.isSafeInteger(value) && value >= 0;
const optionalUsername = (value) =>
  value === undefined ||
  (typeof value === 'string' && usernamePattern.test(value));

export const callbackId = (id) =>
  typeof id === 'string' && id.length > 0 && id.length <= 256;

function validTopic({ threadId, directId }) {
  if (directId !== undefined) {
    return (
      threadId === undefined &&
      Number.isSafeInteger(directId) &&
      directId > 0 &&
      directId < 2 ** 52
    );
  }
  return threadId === undefined || messageId(threadId);
}

export function destination(message) {
  if (!message?.chat) {
    return;
  }
  const chatId = message.chat.id,
    threadId = message.message_thread_id,
    directId = message.direct_messages_topic?.topic_id;
  if (
    !Number.isSafeInteger(chatId) ||
    chatId === 0 ||
    ((message.chat.is_direct_messages ||
      message.direct_messages_topic !== undefined) &&
      directId === undefined) ||
    (message.is_topic_message && threadId === undefined) ||
    !validTopic({ threadId, directId })
  ) {
    return;
  }
  return {
    chatId: String(chatId),
    ...(directId === undefined ? {} : { directId }),
    ...(threadId === undefined ? {} : { threadId }),
  };
}

export function sameTopic(left, right) {
  return (
    left.directId === right.directId &&
    left.chatId === right.chatId &&
    left.threadId === right.threadId
  );
}

export function prompts(record) {
  if (record?.pending?.phase !== 'prompt') {
    return [];
  }
  return [record.pending, ...(record.prompts ?? [])];
}

export function withPrompts(record, [pending, ...others]) {
  const result = { ...record };
  delete result.prompts;
  delete result.pending;
  if (pending) {
    result.pending = pending;
  }
  if (others.length) {
    result.prompts = others;
  }
  return result;
}

function retired(record, { retireBefore, promptBefore }) {
  return (
    retireBefore !== undefined &&
    (record.postAt ?? 0) <= retireBefore &&
    (record.liftAt ?? 0) <= retireBefore &&
    (record.callbacks ?? []).every((entry) => entry.at <= retireBefore) &&
    (record.prompts ?? []).every((entry) => entry.createdAt <= promptBefore) &&
    (!record.pending ||
      (record.pending.phase === 'prompt' &&
        record.pending.createdAt <= promptBefore))
  );
}

function validDelivery(pending) {
  return (
    (pending.phase === 'prompt' ||
      (typeof pending.text === 'string' && pending.text.length <= 4096)) &&
    (pending.phase !== 'cleanup' ||
      (pending.action === 'lift' &&
        messageId(pending.newId) &&
        pending.newId !== pending.oldId))
  );
}

function validPending(pending) {
  if (!pending) {
    return true;
  }
  return (
    ['post', 'lift'].includes(pending.action) &&
    phases.includes(pending.phase) &&
    typeof pending.chatId === 'string' &&
    /^-?[1-9]\d{0,19}$/.test(pending.chatId) &&
    typeof pending.username === 'string' &&
    usernamePattern.test(pending.username) &&
    validTopic(pending) &&
    timestamp(pending.createdAt) &&
    (pending.action !== 'lift' || messageId(pending.oldId)) &&
    validDelivery(pending)
  );
}

function validHistory(record) {
  const { callbacks = [], prompts: others = [] } = record;
  return (
    Array.isArray(callbacks) &&
    callbacks.length <= 128 &&
    callbacks.every((entry) => callbackId(entry?.id) && timestamp(entry.at)) &&
    Array.isArray(others) &&
    others.length < 16 &&
    (!others.length || record.pending?.phase === 'prompt') &&
    others.every((entry) => entry?.phase === 'prompt' && validPending(entry)) &&
    prompts(record).every(
      (entry, i, all) => all.findIndex((item) => sameTopic(item, entry)) === i
    )
  );
}

function validRecord(record) {
  return (
    record &&
    typeof record === 'object' &&
    !Array.isArray(record) &&
    ['postAt', 'liftAt'].every(
      (field) => record[field] === undefined || timestamp(record[field])
    ) &&
    (record.postId === undefined || messageId(record.postId)) &&
    optionalUsername(record.postUsername) &&
    validPending(record.pending) &&
    validHistory(record)
  );
}

/** Bounded application journal over the library's atomic string store. */
export class CommunityState {
  constructor(
    store,
    { channel, channelId, maxUsers = 10000, maxBytes = 4 * 1024 * 1024 } = {}
  ) {
    if (!Number.isInteger(maxUsers) || maxUsers < 1 || maxUsers > 10000) {
      throw new RangeError('Community user limit must be between 1 and 10000');
    }
    if (
      !Number.isInteger(maxBytes) ||
      maxBytes < 256 ||
      maxBytes > 4 * 1024 * 1024
    ) {
      throw new RangeError('Invalid community journal byte limit');
    }
    if (channelId !== undefined && !broadcastId(channelId)) {
      throw new TypeError('Invalid community channel ID');
    }
    this.channelId = channelId;
    this.channel = channel;
    this.store = store;
    this.maxUsers = maxUsers;
    this.maxBytes = maxBytes;
    this.users = {};
  }

  async load() {
    const raw = await this.store.load();
    if (typeof raw !== 'string' || Buffer.byteLength(raw) > this.maxBytes) {
      throw new RangeError('Invalid community journal size');
    }
    const state = raw
      ? parseStoredJson(raw, 'community journal')
      : { version: 1, users: {} };
    if (
      state?.version !== 1 ||
      !state.users ||
      typeof state.users !== 'object' ||
      Array.isArray(state.users) ||
      Object.keys(state.users).length > this.maxUsers
    ) {
      throw new TypeError('Invalid community journal');
    }
    if (state.channel !== undefined && state.channel !== this.channel) {
      throw new TypeError('Community journal belongs to a different channel');
    }
    for (const [id, record] of Object.entries(state.users)) {
      if (!/^[1-9]\d{0,19}$/.test(id) || !validRecord(record)) {
        throw new TypeError('Invalid community journal user');
      }
    }
    this.restoreChannel(state);
    this.users = state.users;
  }

  restoreChannel(state) {
    if (state.channelId !== undefined) {
      this.bind(state.channelId);
    } else if (
      this.channel &&
      this.channelId === undefined &&
      Object.keys(state.users).length
    ) {
      throw new TypeError(
        'Legacy community journal requires a verified channel ID'
      );
    }
  }

  bind(id) {
    if (
      !broadcastId(id) ||
      (this.channelId !== undefined && this.channelId !== id)
    ) {
      throw new TypeError('Unexpected community channel ID');
    }
    this.channelId = id;
  }

  async write(id, record, retirement = {}) {
    if (!/^[1-9]\d{0,19}$/.test(id) || !validRecord(record)) {
      throw new TypeError('Invalid community journal update');
    }
    const users = { ...this.users, [id]: globalThis.structuredClone(record) };
    if (Object.keys(users).length > this.maxUsers) {
      for (const key of Object.keys(users)) {
        if (key !== id && retired(users[key], retirement)) {
          delete users[key];
        }
      }
    }
    if (Object.keys(users).length > this.maxUsers) {
      throw new RangeError('Community user limit exceeded');
    }
    const raw = JSON.stringify({
      version: 1,
      channel: this.channel,
      channelId: this.channelId,
      users,
    });
    if (Buffer.byteLength(raw) > this.maxBytes) {
      throw new RangeError('Community journal byte limit exceeded');
    }
    await this.store.save(raw);
    this.users = users;
  }
}
