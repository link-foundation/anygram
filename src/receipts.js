import { forumTopic } from './account-topic.js';
import {
  revoked,
  flood,
  serverFailure,
  retryMilliseconds,
} from './portable.js';
import { renderStatus } from './status.js';
import { peerId } from './evidence.js';
export { evidence } from './evidence.js';
import { randomUUID } from 'node:crypto';
import { TelegramError, setupFailure } from './errors.js';
import { digest, pack, unpack } from './journal.js';
import { collectUploads, readUploads } from './bot-api-upload.js';
import { botTextParams } from './formatting.js';
import { createRequestScope } from './http.js';
import { InputFile } from './input-file.js';
import { outgoing } from './pacing.js';

// Lookup results have disjoint shapes. A partial or contradictory read
// cannot authorize another external write, even when it has a truthy flag.
export function lookupOutcome(result, telegram = false) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return 'unknown';
  }
  const value = Object.hasOwn(result, 'value');
  if ('absent' in result) {
    return Object.hasOwn(result, 'absent') &&
      result.absent === true &&
      !('accepted' in result) &&
      !('value' in result)
      ? 'absent'
      : 'unknown';
  }
  const confirmed = telegram
    ? Object.hasOwn(result, 'accepted') && result.accepted === true
    : !('accepted' in result);
  return confirmed && value ? 'confirmed' : 'unknown';
}

function eventChat(message, body) {
  const peer = message?.peer_id;
  return (
    message?.chat?.id ??
    message?.chat_id ??
    body.chat?.id ??
    peer?.channel_id ??
    peer?.chat_id ??
    peer?.user_id
  );
}
function eventTopic(message) {
  return (
    message?.message_thread_id ??
    message?.direct_messages_topic?.topic_id ??
    message?.reply_to?.reply_to_top_id
  );
}
function eventSender(message, body) {
  return (
    body.from?.id ??
    message?.from?.id ??
    message?.from_id?.user_id ??
    message?.sender_id?.user_id
  );
}
function messageIdentity(update, kind, message, chat, stream) {
  if (
    kind === 'callback_query' &&
    typeof update.callback_query?.id === 'string' &&
    update.callback_query.id.length
  ) {
    // A fresh click on the same message has its own opaque query ID.
    return { logical: digest(`callback/${update.callback_query.id}`) };
  }
  const mid = /message|channel_post/i.test(kind)
    ? (message?.message_id ?? message?.id)
    : undefined;
  if (mid === undefined || chat === undefined) {
    return { mid };
  }
  const revision = /edit/i.test(kind)
    ? (message.edit_date ?? update.pts ?? update.update_id)
    : 'original';
  return { mid, logical: digest([stream, mid, revision].join('/')) };
}
function hasCommand(message) {
  return /^\/[\w]+(?:@\w+)?(?:\s|$)/.test(
    message?.content?.text?.text ??
      message?.text ??
      message?.message ??
      message?.caption
  );
}
function eventMessage(update, body) {
  return body.message?.chat ? body.message : update._ ? update.message : body;
}
function eventKey(update, logical) {
  return update._
    ? (logical ?? digest(JSON.stringify(pack(update))))
    : String(update.update_id);
}
export function eventInfo(update) {
  const kind = update._ ?? Object.keys(update).find((k) => k !== 'update_id');
  const body = update[kind] ?? update;
  const message = eventMessage(update, body);
  const chat = eventChat(message, body);
  // Preserve the original partition and deduplication keys on replay.
  const partition = eventTopic(message);
  const topic = partition ?? (update._ ? forumTopic(message) : undefined);
  const business = message?.business_connection_id;
  const sender = eventSender(message, body);
  const stream = digest(
    [message?.peer_id?._, chat ?? body.id ?? kind, partition, business].join(
      '/'
    )
  );
  const { mid, logical } = messageIdentity(update, kind, message, chat, stream);
  const key = eventKey(update, logical);
  return {
    kind,
    key,
    logical,
    stream,
    chat: chat?.toString(),
    id: mid?.toString(),
    topic: typeof topic === 'bigint' ? String(topic) : topic,
    business,
    sender: sender?.toString(),
    command: mid !== undefined && hasCommand(message),
  };
}

const reasons = new Map([
  ['OPERATOR_CANCELLED', 'cancelled'],
  ['SHUTDOWN', 'shutdown'],
  ['LEASE_LOST', 'lease-lost'],
  ['POLLING_CONFLICT', 'conflict'],
  ['QUEUE_FULL', 'governor'],
  ['QUEUE_TIMEOUT', 'governor'],
  ['HISTORY_UNAVAILABLE', 'history'],
  ['NOT_SENT', 'transport'],
  ['UNSAFE_EFFECT', 'uncertain'],
]);
export function retryable(reason) {
  return [
    'transport',
    'server',
    'flood',
    'deadline',
    'governor',
    'shutdown',
    'lease-lost',
    'history',
    'invalid-response',
  ].includes(reason);
}
function transportReason(error, e, writing) {
  if (
    [error, e.cause].some(
      (c) => c?.notSent === true || c?.phase === 'before-send'
    ) ||
    setupFailure(e.cause?.code ?? e.code)
  ) {
    return 'transport';
  }
  if (writing) {
    return 'uncertain';
  }
  if (['AbortError', 'TimeoutError'].includes(error?.name)) {
    return 'deadline';
  }
  return serverFailure(Number(e.code)) ? 'server' : 'transport';
}
function responseReason(e, code, type, writing) {
  // A retry hint still paces the next request. It cannot establish that a
  // failed gateway or server did not already apply this write.
  if (
    e.type === 'BOT_API_ERROR' &&
    (serverFailure(e.httpStatus) || serverFailure(code))
  ) {
    return writing ? 'uncertain' : 'server';
  }
  if (type === 'INVALID_RESPONSE' || e.type === 'INVALID_RESPONSE') {
    return writing ? 'uncertain' : 'invalid-response';
  }
  return undefined;
}
export function classify(error, writing = false) {
  const e = TelegramError.from(error);
  const code = Number(e.code);
  const type = error?.type ?? e.type;
  const response = responseReason(e, code, type, writing);
  if (response) {
    return response;
  }
  if (
    revoked(code) ||
    /CHAT_WRITE_FORBIDDEN|BOT_BLOCKED|USER_IS_BLOCKED|AUTH_KEY_UNREGISTERED|CHANNEL_PRIVATE/.test(
      e.message
    )
  ) {
    return 'revoked';
  }
  if (code === 409) {
    return 'conflict';
  }
  if (flood(code) || e.retryAfter > 0) {
    return 'flood';
  }
  const reason = reasons.get(type);
  if (reason) {
    return typedReason(reason, writing);
  }
  if (code >= 400 && code < 500) {
    return 'rejected';
  }
  return transportReason(error, e, writing);
}
export function retryDelay(attempts, error, config) {
  const backoff =
    Math.min(60000, 500 * 2 ** Math.min(8, attempts)) *
    (1 + (config.random ?? Math.random)());
  const requested = Number(TelegramError.from(error).retryAfter);
  const retryAfter =
    Number.isFinite(requested) && requested > 0 ? requested : 0;
  return {
    retryAfter,
    delay: Math.ceil(Math.max(backoff, retryMilliseconds(retryAfter))),
  };
}
export function failure(item, error, now, config, writing = false) {
  const reason = classify(error, writing);
  item.reason = reason;
  item.status = retryable(reason)
    ? item.attempts >= (config.maxAttempts ?? 6)
      ? 'exhausted'
      : 'pending'
    : reason;
  const { delay, retryAfter } = retryDelay(item.attempts, error, config);
  item.retryAfter = retryAfter;
  item.due = now + delay;
  if (item.status === 'exhausted' && !item.rechecked) {
    item.reviewAt = Math.max(item.due, now + (config.recheckMs ?? 3600000));
  }
}
async function snapshot(params, config, options) {
  params = botTextParams(params);
  const { fields, files } = collectUploads(params, {
    reference: ({ name }) => Symbol(name),
  });
  if (!files.length) {
    return pack(params);
  }
  const saved = new Map();
  const scope = createRequestScope(
    { signal: options.signal, timeout: options.timeout ?? 30000 },
    new TelegramError('Upload snapshot timed out', { type: 'NOT_SENT' })
  );
  try {
    for await (const f of readUploads(files, {
      signal: scope.signal,
      maxBytes: config.maxUploadBytes ?? 64 * 1024 * 1024,
      fetch: config.fetch ?? globalThis.fetch,
    })) {
      const file = new InputFile(f.bytes, f.input.filename);
      file.mimeType = f.mimeType;
      saved.set(f.reference, file);
    }
  } finally {
    scope.dispose();
  }
  const visit = (v) =>
    saved.get(v) ??
    (Array.isArray(v)
      ? v.map(visit)
      : v && typeof v === 'object'
        ? Object.fromEntries(Object.entries(v).map(([k, c]) => [k, visit(c)]))
        : v);
  return pack(visit(fields));
}

export function answers(row, item) {
  if (item.optional) {
    return false;
  }
  const params = unpack(item.payload);
  if (params.chat_id === undefined) {
    const peer = peerId(params.to_peer ?? params.peer);
    return peer === undefined ? !row.chat : String(peer) === row.chat;
  }
  const topic = params.message_thread_id ?? params.direct_messages_topic_id;
  const reply =
    params.reply_parameters?.message_id ?? params.reply_to_message_id;
  return (
    String(params.chat_id) === row.chat &&
    String(topic) === String(row.topic) &&
    (!reply || !row.id || String(reply) === row.id) &&
    params.business_connection_id === row.business
  );
}

export class Work {
  constructor(runtime, row, lease) {
    this.runtime = runtime;
    this.row = row;
    this.lease = lease;
    this.key = digest(`${runtime.journal.key}/${row.key}`);
    this.required = row.command;
    this.staged = [];
    this.index = 0;
  }
  requireReply(required = true) {
    this.explicit = true;
    this.required = required;
  }
  disposition(status) {
    if (
      ![
        'filtered',
        'unsupported',
        'unauthorized',
        'cancelled',
        'no-reply',
      ].includes(status)
    ) {
      throw new TypeError('Invalid disposition');
    }
    this.outcome = status;
    this.required = false;
  }
  result(value) {
    this.value = pack(value);
  }
  intent(method, params, { deadline, optional = false } = {}) {
    if (deadline !== undefined && !Number.isSafeInteger(deadline)) {
      throw new RangeError('Invalid delivery deadline');
    }
    if (!outgoing(method)) {
      throw new TypeError('Expected a Telegram message operation');
    }
    this.staged.push({ method, params, deadline, optional });
  }
  reply(text, options = {}) {
    if (this.runtime.protocol !== 'bot') {
      throw new Error(
        'Use intent with an authorized account peer and native random_id'
      );
    }
    const { chat, id, business, topic } = this.row;
    if (!chat) {
      throw new TypeError('Reply requires a chat');
    }
    const source = unpack(this.row.update);
    const message = source[this.row.kind];
    this.intent('sendMessage', {
      chat_id: message?.chat?.id ?? chat,
      business_connection_id: business,
      ...(message?.direct_messages_topic
        ? { direct_messages_topic_id: topic }
        : { message_thread_id: topic }),
      ...(id && { reply_parameters: { message_id: Number(id) } }),
      text,
      ...options,
    });
  }
  status(text, options = {}) {
    if (this.card || !this.row.id || !this.runtime.journal.sender) {
      throw new Error('Status requires a single identified command and bot');
    }
    const { body, fallback } = renderStatus({ ...options, text });
    this.progress(body.text, body);
    this.staged.at(-1).fallback = fallback;
    this.card = { open: `part-${this.staged.length - 1}`, revision: 0 };
    this.requireReply();
    return this.row.key;
  }
  progress(text, options) {
    this.reply(text, options);
    this.staged.at(-1).optional = true;
  }
  acknowledge({ interval = 3600000, reminders = 2 } = {}) {
    const item = this.staged.at(-1);
    if (
      this.runtime.protocol !== 'bot' ||
      !item ||
      item.optional ||
      !this.row.sender ||
      !Number.isInteger(reminders) ||
      reminders < 0 ||
      reminders > 10 ||
      !Number.isFinite(interval) ||
      interval < 1000
    ) {
      throw new TypeError('Invalid acknowledgement request');
    }
    const token = `ack:${randomUUID()}`;
    item.params.reply_markup = {
      inline_keyboard: [
        ...(item.params.reply_markup?.inline_keyboard ?? []),
        [{ text: 'Acknowledge', callback_data: token }],
      ],
    };
    this.ack = {
      token,
      interval,
      reminders,
      part: this.staged.length - 1,
      status: 'waiting',
    };
  }
  // Call after application authorization. Reserve until the first effect or
  // committed outbox, then pin the account to prevent cross-bot replay.
  async claim(group) {
    if (
      !this.row.logical ||
      !group ||
      typeof group !== 'string' ||
      this.group ||
      this.index ||
      this.staged.length
    ) {
      throw new Error('Claim a logical message before work');
    }
    this.group = digest(group);
    const result = await this.reserve(false);
    if (result === 'busy') {
      throw new TelegramError('Peer ownership pending', { type: 'LEASE_LOST' });
    }
    if (!result) {
      this.group = undefined;
      this.disposition('filtered');
      return false;
    }
    return true;
  }
  reserve(pin) {
    const { journal, lease } = this.runtime;
    return journal.transaction(
      this.row.logical,
      (s, t) => {
        if (s.owner && s.owner !== this.key) {
          if (s.pinned) {
            return false;
          }
          if (s.until > t) {
            return 'busy';
          }
        }
        if (pin && s.owner !== this.key) {
          return false;
        }
        s.owner = this.key;
        s.until = t + lease;
        if (pin) {
          s.pinned = true;
        }
        return true;
      },
      this.group
    );
  }
  async pin() {
    if (!this.group) {
      return;
    }
    await this.runtime.owned(this, () => {});
    if ((await this.reserve(true)) !== true) {
      throw new TelegramError('Lost peer ownership', { type: 'LEASE_LOST' });
    }
  }
  async effect(name, run, reconcile) {
    await this.pin();
    const key = digest(`${this.key}/${name}`);
    const previous = await this.runtime.owned(this, (row) => {
      const saved = row.effects[key];
      row.effects[key] ??= { status: 'started' };
      return saved;
    });
    if (previous?.status === 'done') {
      return unpack(previous.value);
    }
    const externalKey = previous?.externalKey ?? key;
    const found = previous ? await reconcile?.(externalKey) : { absent: true };
    const outcome = lookupOutcome(found);
    if (outcome === 'unknown') {
      throw new TelegramError('External effect requires reconciliation', {
        type: 'UNSAFE_EFFECT',
      });
    }
    const value = outcome === 'absent' ? await run(externalKey) : found.value;
    await this.runtime.owned(this, (row) => {
      row.effects[key] = { status: 'done', value: pack(value) };
    });
    return value;
  }
  async prepare({ method, params, optional, deadline }, id, options = {}) {
    const payload =
      this.runtime.protocol === 'bot'
        ? await snapshot(params, this.runtime.config, {
            signal: this.signal,
            ...options,
          })
        : pack(params);
    return {
      id,
      method,
      payload,
      optional,
      deadline,
      attempts: 0,
      status: 'pending',
      backend: this.row.route,
    };
  }
  async commit() {
    if (!this.outcome || this.staged.length) {
      await this.pin();
    }
    const intents = [];
    for (const item of this.staged) {
      const prepared = await this.prepare(item, `part-${intents.length}`);
      if (item.fallback) {
        prepared.fallback = item.fallback;
      }
      intents.push(prepared);
    }
    await this.runtime.owned(this, (row, now) => {
      row.status = 'done';
      row.finished = now;
      row.required = this.required;
      row.result = this.value;
      row.disposition = this.outcome ?? 'processed';
      row.intents.push(...intents);
      if (this.card) {
        row.card = this.card;
      }
      if (this.ack) {
        row.ack = { ...this.ack, id: intents[this.ack.part].id };
      }
      if (row.required && !row.intents.some((i) => answers(row, i))) {
        row.disposition = 'missing-reply';
      }
      if (!row.required && !row.intents.length && !this.outcome) {
        row.disposition = 'no-reply';
      }
    });
  }
  async immediate(method, params, options, send, pacing) {
    await this.pin();
    const peer = params.peer;
    const target =
      params.chat_id ??
      peer?.user_id ??
      peer?.chat_id ??
      peer?.channel_id ??
      peer;
    const optional = !!(
      this.catching ||
      String(target) !== this.row.chat ||
      this.auxiliary
    );
    const id = `${this.catching ? 'error' : 'live'}-${this.index++}`;
    const intent = await this.prepare(
      { method, params, optional },
      id,
      options
    );
    const item = await this.runtime.owned(this, (row) => {
      const existing = row.intents.find((i) => i.id === id);
      if (existing) {
        if (
          JSON.stringify(existing.payload) !== JSON.stringify(intent.payload) ||
          existing.method !== method
        ) {
          throw new Error('Reply changed during recovery');
        }
        return existing;
      }
      row.intents.push(intent);
      return intent;
    });
    if (item.status === 'accepted') {
      return unpack(item.response);
    }
    return this.runtime.deliver(this, item, (body) =>
      pacing.perform(method, params, options, () => send(body))
    );
  }
}

function typedReason(reason, writing) {
  return writing && ['lease-lost', 'shutdown', 'cancelled'].includes(reason)
    ? 'uncertain'
    : reason;
}
