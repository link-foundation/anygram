import { randomUUID } from 'node:crypto';
import { TelegramError } from './errors.js';
import { digest, pack, unpack } from './journal.js';
import { collectUploads, readUploads } from './bot-api-upload.js';
import { botTextParams } from './formatting.js';
import { createRequestScope } from './http.js';
import { InputFile } from './input-file.js';
import { outgoing } from './pacing.js';

function eventChat(message, body) {
  const peer = message?.peer_id;
  return (
    message?.chat?.id ??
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
  return body.from?.id ?? message?.from?.id ?? message?.from_id?.user_id;
}
function messageIdentity(update, kind, message, chat, stream) {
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
    message?.text ?? message?.message ?? message?.caption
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
  const topic = eventTopic(message);
  const business = message?.business_connection_id;
  const sender = eventSender(message, body);
  const stream = digest(
    [message?.peer_id?._, chat ?? body.id ?? kind, topic, business].join('/')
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

function notSent(error, e) {
  return (
    ['QUEUE_FULL', 'NOT_SENT', 'QUEUE_TIMEOUT'].includes(e.type) ||
    error?.notSent === true ||
    /^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN)$/.test(e.cause?.code ?? e.code)
  );
}
export function classify(error, writing) {
  const e = TelegramError.from(error);
  const code = Number(e.code);
  if (
    [401, 403].includes(code) ||
    /CHAT_WRITE_FORBIDDEN|BOT_BLOCKED|USER_IS_BLOCKED|AUTH_KEY_UNREGISTERED/.test(
      e.message
    )
  ) {
    return 'revoked';
  }
  if (code === 429 || code === 420 || e.retryAfter > 0) {
    return 'flood';
  }
  if (notSent(error, e)) {
    return 'transport';
  }
  if (code >= 400 && code < 500 && e.type !== 'INVALID_RESPONSE') {
    return 'rejected';
  }
  if (writing) {
    return 'uncertain';
  }
  if (error?.name === 'AbortError') {
    return 'cancelled';
  }
  return code >= 500 ? 'server' : 'transport';
}
export function failure(item, error, now, config, writing = false) {
  const reason = classify(error, writing);
  item.reason = reason;
  const transient = ['transport', 'server', 'flood'].includes(reason);
  item.status = transient
    ? item.attempts >= (config.maxAttempts ?? 6)
      ? 'exhausted'
      : 'pending'
    : reason;
  const delay =
    Math.min(60000, 500 * 2 ** Math.min(8, item.attempts)) *
    (1 + (config.random ?? Math.random)());
  item.due =
    now +
    Math.max(
      Math.ceil(delay),
      1000 * (TelegramError.from(error).retryAfter ?? 0)
    );
}

function peerId(peer) {
  return (
    peer?.user_id ??
    peer?.userId ??
    peer?.chat_id ??
    peer?.chatId ??
    peer?.channel_id ??
    peer?.channelId ??
    peer?.id ??
    peer
  );
}
function matchingUpdates(value, params) {
  const tokens = [
    params.random_id ?? params.randomId,
    ...(params.multi_media ?? params.multiMedia ?? []).map(
      (m) => m.random_id ?? m.randomId
    ),
  ]
    .flat()
    .filter((id) => id !== undefined)
    .map(String);
  const matches = value.updates.filter(
    (u) =>
      /^(?:updateMessageID|UpdateMessageID)$/.test(u._ ?? u.className) &&
      tokens.includes(String(u.random_id ?? u.randomId))
  );
  if (matches.length) {
    return matches;
  }
  const peer = peerId(params.to_peer ?? params.peer);
  return value.updates
    .map((u) => u.message)
    .filter((m) => {
      const destination = peerId(m?.peer_id ?? m?.peerId);
      return (
        m?.id !== undefined &&
        m.out !== false &&
        destination !== undefined &&
        String(destination) === String(peer) &&
        (params.message === undefined || params.message === m.message)
      );
    });
}

function receiptParts(value, params, protocol) {
  const parts = Array.isArray(value)
    ? value
    : Array.isArray(value?.updates) && protocol !== 'bot'
      ? matchingUpdates(value, params)
      : [value];
  const ids = parts
    .map((m) =>
      m?.sending_state
        ? undefined
        : (m?.message_id ?? (protocol !== 'bot' ? m?.id : undefined))
    )
    .filter((id) => /^[1-9]\d*$/.test(String(id)))
    .map(String);
  return { ids, parts };
}
function expectedReplies(method, params) {
  return method === 'sendMediaGroup'
    ? params.media?.length
    : (params.multi_media?.length ??
        params.multiMedia?.length ??
        params.message_ids?.length ??
        (Array.isArray(params.id) ? params.id.length : 1));
}
export function evidence(method, value, params, protocol = 'bot') {
  if (!outgoing(method)) {
    return;
  }
  if (value === true && method.startsWith('edit') && params.inline_message_id) {
    return { accepted: true, ids: [] };
  }
  const { ids, parts } = receiptParts(value, params, protocol);
  const expected = expectedReplies(method, params);
  if (
    !ids.length ||
    new Set(ids).size < expected ||
    parts.some(
      (m) =>
        m?.chat?.id !== undefined &&
        /^-?\d+$/.test(params.chat_id) &&
        String(m.chat.id) !== String(params.chat_id)
    )
  ) {
    return;
  }
  const edited = params.message_id ?? params.id;
  if (
    /^(messages\.)?edit/i.test(method) &&
    edited &&
    !ids.includes(String(edited))
  ) {
    return;
  }
  return {
    accepted: true,
    ids,
    operation: value?.receipt
      ? digest(JSON.stringify(pack(value.receipt)))
      : undefined,
  };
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
    (topic === undefined || String(topic) === String(row.topic)) &&
    (!reply || !row.id || String(reply) === row.id) &&
    (!params.business_connection_id ||
      params.business_connection_id === row.business)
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
  async effect(name, run, reconcile) {
    const key = digest(`${this.key}/${name}`);
    const previous = await this.runtime.owned(this, (row) => {
      const saved = row.effects[key];
      row.effects[key] ??= { status: 'started' };
      return saved;
    });
    if (previous?.status === 'done') {
      return unpack(previous.value);
    }
    const found = previous ? await reconcile?.(key) : { absent: true };
    if (!found || (!found.absent && !Object.hasOwn(found, 'value'))) {
      throw new TelegramError('External effect requires reconciliation', {
        type: 'UNSAFE_EFFECT',
      });
    }
    const value = found.absent ? await run(key) : found.value;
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
    const intents = [];
    for (const item of this.staged) {
      intents.push(await this.prepare(item, `part-${intents.length}`));
    }
    await this.runtime.owned(this, (row, now) => {
      row.status = 'done';
      row.finished = now;
      row.required = this.required;
      row.result = this.value;
      row.disposition = this.outcome ?? 'processed';
      row.intents.push(...intents);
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
