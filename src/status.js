import { newer } from './portable.js';
import { pack, unpack } from './journal.js';
import { TelegramError } from './errors.js';

export function renderStatus({ text, parse_mode, entities, compact, url }) {
  if (typeof text !== 'string' || !text) {
    throw new TypeError('A status needs text');
  }
  let fallback;
  if (compact !== undefined) {
    if (
      typeof compact !== 'string' ||
      !compact ||
      typeof url !== 'string' ||
      new globalThis.URL(url).protocol !== 'https:'
    ) {
      throw new TypeError('Provide a compact status and HTTPS details link');
    }
    fallback = `${compact}\n${url}`;
    if (fallback.length > 4096) {
      throw new RangeError('Compact status too long');
    }
  }
  if (text.length > 4096) {
    if (!fallback) {
      throw new RangeError('Status needs a compact rendering');
    }
    return { body: { text: fallback } };
  }
  return { body: { text, parse_mode, entities }, fallback };
}
export function queueStatus(row, request) {
  const card = row?.card;
  const { revision, final = false, cancel = false } = request;
  if (!Number.isSafeInteger(revision) || revision < 1) {
    throw new RangeError('Invalid status revision');
  }
  if (!card || card.closed || !newer(revision, card.revision)) {
    return false;
  }
  card.next = {
    ...renderStatus(request),
    revision,
    final: !!final && !cancel,
    cancel: !!cancel,
  };
  card.revision = revision;
  card.closed = !!(final || cancel);
  return true;
}
// Only replace work that has not crossed the send boundary. In-flight or
// ambiguous edits must be resolved first to prevent a late regression.
export function stageStatus(row) {
  const card = row.card;
  if (!card?.next || !card.target) {
    return;
  }
  const prior = row.intents.find((i) => i.revision > 0);
  if (['uncertain', 'sending'].includes(prior?.status)) {
    return;
  }
  const { body, fallback, revision, final, cancel } = card.next;
  const open = row.intents.find((i) => i.id === card.open);
  const { chat_id, business_connection_id } = unpack(open.payload);
  const payload = pack({
    ...body,
    chat_id,
    business_connection_id,
    message_id: Number(card.target),
  });
  row.intents = row.intents.filter((i) => !i.revision);
  row.intents.push({
    method: 'editMessageText',
    id: `status-${revision}`,
    backend: open.backend,
    payload,
    attempts: 0,
    status: 'pending',
    revision,
    optional: !final,
    final,
    cancel,
    fallback,
  });
  delete card.next;
}
export function statusEvidence(item, row) {
  const params = unpack(item.payload);
  if (!item.revision) {
    return params;
  }
  const source = unpack(
    row.intents.find((i) => i.id === row.card.open).payload
  );
  return {
    ...params,
    message_thread_id: source.message_thread_id,
    direct_messages_topic_id: source.direct_messages_topic_id,
    reply_parameters: source.reply_parameters,
  };
}
export function recordStatus(row, item, now) {
  const card = row.card;
  if (!card) {
    return;
  }
  if (item.id === card.open || item.revision) {
    card.last = item.response;
  }
  if (item.id === card.open) {
    card.target = item.receipt.ids[0];
  }
  if (item.revision) {
    card.applied = item.revision;
    if (item.final || item.cancel) {
      row.disposition = item.cancel ? 'cancelled' : 'processed';
      row.required = !item.cancel;
      row.finished = now;
    }
  }
}
export function compactRetry(i, error) {
  const e = TelegramError.from(error);
  if (
    !i.fallback ||
    Number(e.code) !== 400 ||
    !/parse entities|too long|entities too long|entity offset|message_too_long/i.test(
      e.message
    )
  ) {
    return false;
  }
  const p = unpack(i.payload);
  delete p.parse_mode;
  delete p.entities;
  p.text = i.fallback;
  i.payload = pack(p);
  delete i.fallback;
  i.status = 'pending';
  i.reason = 'compact';
  i.attempts = 0;
  return true;
}
