import { digest } from './journal.js';
import { eventInfo } from './receipts.js';

export function markGap(state, from, to, { chat, irrecoverable = false } = {}) {
  if (
    !Number.isSafeInteger(from) ||
    !Number.isSafeInteger(to) ||
    from < state.created ||
    to <= from
  ) {
    throw new RangeError('Invalid coverage interval');
  }
  const key = digest([from, to, chat].join('/'));
  const previous = state.gaps.find((g) => g.key === key);
  if (previous && irrecoverable) {
    previous.status = 'irrecoverable';
  }
  if (!previous) {
    state.gaps.push({
      key,
      from,
      to,
      scope: chat === undefined ? undefined : digest(chat),
      status: irrecoverable ? 'irrecoverable' : 'unknown',
      sources: {},
    });
  }
  return key;
}
export function coverage(state, chat) {
  const scope = digest(chat.chat);
  const gaps = state.gaps
    .filter((g) => !g.scope || g.scope === scope)
    .map((g) => ({
      from: g.from,
      to: g.to,
      status: g.sources[scope]?.status ?? g.status,
    }));
  const status =
    ['irrecoverable', 'unknown', 'pending'].find((s) =>
      gaps.some((g) => g.status === s)
    ) ?? (gaps.length ? 'complete' : 'unknown');
  return { gaps, status };
}
function validate(options) {
  const {
    chat,
    consent,
    allowlist,
    credential,
    source,
    maxPages = 5,
    limit = 100,
    overlap = 60000,
  } = options;
  if (
    consent !== true ||
    !credential ||
    !allowlist?.map(String).includes(String(chat)) ||
    !source?.verify ||
    !source.authorize ||
    !source.priorEffect
  ) {
    throw new Error(
      'Explicit archive consent, credentials, chat and verification required'
    );
  }
  return validateBounds(limit, maxPages, overlap);
}
function validateBounds(limit, maxPages, overlap) {
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100 ||
    !Number.isInteger(maxPages) ||
    maxPages < 1 ||
    maxPages > 100 ||
    !Number.isInteger(overlap) ||
    overlap < 0 ||
    overlap > 3600000
  ) {
    throw new RangeError('Invalid backfill bounds');
  }
  return { limit, maxPages, overlap };
}
function checkRecord(update, chat) {
  const fields = Object.keys(update ?? {}).filter((k) => k !== 'update_id');
  const body = /^(?:edited_)?(?:message|channel_post|business_message)$/.test(
    fields[0]
  )
    ? update[fields[0]]
    : undefined;
  if (
    !body ||
    fields.length !== 1 ||
    (fields[0].startsWith('edited_') &&
      (!Number.isSafeInteger(body.edit_date) || body.edit_date < body.date)) ||
    String(body.chat?.id) !== String(chat) ||
    !Number.isSafeInteger(body.message_id) ||
    !Number.isSafeInteger(update.update_id)
  ) {
    throw new Error('Invalid history record');
  }
  return 1000 * (body.edit_date ?? body.date);
}
async function verified(record, options, range, now) {
  const { source, chat, credential } = options;
  const update = record.update;
  const date = checkRecord(update, chat);
  if (
    !Number.isSafeInteger(date) ||
    date < range.from ||
    date >= range.to ||
    date > now
  ) {
    throw new Error('Invalid history record');
  }
  if (
    (await source.verify(record, { chat, credential, now })) !== true ||
    (await source.authorize(chat, credential, update)) !== true
  ) {
    throw new Error('History provenance, freshness or permissions unverified');
  }
  const prior = await source.priorEffect(eventInfo(update).logical, update);
  if (typeof prior !== 'boolean') {
    throw new Error('Unknown prior effects');
  }
  return { prior, update };
}
export async function backfill(runtime, options) {
  const { limit, maxPages, overlap } = validate(options);
  const { source, credential, chat, key } = options;
  const scope = digest(chat);
  const gap = await runtime.tx((s, t) => {
    const g = s.gaps.find((candidate) => candidate.key === key);
    if (
      !g ||
      g.to > t ||
      (g.scope && g.scope !== scope) ||
      g.from < s.created
    ) {
      throw new Error('No matching blind interval');
    }
    if (g.sources[scope]?.status === 'unknown') {
      delete g.sources[scope];
    }
    g.sources[scope] ??= { status: 'pending' };
    return g;
  });
  let { cursor, status } = gap.sources[scope];
  if (status !== 'pending') {
    return status;
  }
  const range = { from: gap.from, to: gap.to };
  for (let page = 0; page < maxPages; page++) {
    if ((await source.authorize(chat, credential)) !== true) {
      throw new Error('History access denied');
    }
    const result = await source.page({
      ...range,
      overlap,
      chat,
      credential,
      cursor,
      limit,
    });
    validatePage(result, limit, cursor);
    const updates = [];
    for (const record of result.records) {
      const { prior, update } = await verified(
        record,
        options,
        range,
        runtime.journal.now()
      );
      if (prior) {
        await runtime.importReceipt(update, {
          required: eventInfo(update).command,
          history: true,
        });
      } else {
        updates.push(update);
      }
    }
    await runtime.capture(updates, { history: true });
    status =
      result.next !== undefined
        ? 'pending'
        : result.complete === true
          ? 'complete'
          : result.irrecoverable === true
            ? 'irrecoverable'
            : 'unknown';
    await runtime.tx((s) => {
      const saved = s.gaps.find((g) => g.key === key).sources[scope];
      if (saved.cursor !== cursor || saved.status !== 'pending') {
        throw new Error('Concurrent backfill');
      }
      Object.assign(saved, { cursor: result.next, status });
    });
    if (status !== 'pending') {
      break;
    }
    cursor = result.next;
  }
  return status;
}

function validatePage(result, limit, cursor) {
  if (
    !Array.isArray(result.records) ||
    result.records.length > limit ||
    (result.next !== undefined &&
      (typeof result.next !== 'string' ||
        result.next === cursor ||
        result.next.length > 4096))
  ) {
    throw new Error('Invalid archive page');
  }
}
