import { stalePollOffset } from './portable.js';
import { digest, pack } from './journal.js';
import { eventInfo, answers, evidence } from './receipts.js';
import { outgoing } from './pacing.js';
import { markGap } from './coverage.js';

export function prepareReply(runtime, reply, index, info) {
  const {
    method,
    params,
    value,
    status = 'accepted',
    optional = false,
    due = 0,
  } = reply;
  if (
    !outgoing(method) ||
    !params ||
    !Number.isSafeInteger(due) ||
    !['accepted', 'pending', 'uncertain'].includes(status)
  ) {
    throw new TypeError('Invalid imported operation');
  }
  const receipt =
    status === 'accepted'
      ? evidence(method, value, params, 'bot', runtime.journal.sender, info)
      : undefined;
  if (status === 'accepted' && !receipt) {
    throw new Error('Invalid imported reply evidence');
  }
  if (status === 'pending' && value !== undefined) {
    throw new Error('Pending operation already has a response');
  }
  return {
    id: `import-${index}`,
    method,
    payload: pack(params),
    response: pack(value),
    receipt,
    status,
    optional,
    due,
    attempts: 0,
    backend: runtime.backend(),
  };
}
function callback(row, ack) {
  if (!ack) {
    return;
  }
  const {
    token,
    part = 0,
    status = 'waiting',
    due,
    interval = 3600000,
    reminders = 0,
  } = ack;
  const item = row.intents[part];
  if (
    !item?.receipt ||
    !row.sender ||
    typeof token !== 'string' ||
    !/^ack:[\w-]{1,60}$/.test(token) ||
    !['waiting', 'acknowledged', 'escalated'].includes(status)
  ) {
    throw new Error('Invalid imported acknowledgement');
  }
  checkReminders(reminders, interval, due);
  return {
    id: item.id,
    token,
    status,
    due: status === 'waiting' ? due : undefined,
    interval,
    reminders,
  };
}
function prepare(runtime, record) {
  const {
    update,
    state = 'processed',
    replies = [],
    effects = [],
    required = true,
  } = record;
  if (
    !Number.isSafeInteger(update?.update_id) ||
    !['pending', 'processed', 'filtered', 'retired'].includes(state)
  ) {
    throw new Error('Invalid migration record');
  }
  const info = eventInfo(update);
  const work = digest(`${runtime.journal.key}/${info.key}`);
  const intents = replies.map((reply, i) =>
    prepareReply(runtime, reply, i, info)
  );
  if (state !== 'processed' && intents.length) {
    throw new Error('Only processed work can have replies');
  }
  const row = {
    ...info,
    intents,
    effects: effectsOf(work, effects),
    required: state === 'filtered' ? false : required,
    result: pack(record.result),
    route: runtime.backend(),
    fingerprint: digest(JSON.stringify(pack(record))),
  };
  row.ack = callback(row, record.ack);
  if (record.card) {
    restoreCard(row, record.card);
  }
  return { state, row, update };
}
function checkReminders(reminders, interval, due) {
  if (
    !Number.isSafeInteger(reminders) ||
    reminders < 0 ||
    reminders > 10 ||
    !Number.isSafeInteger(interval) ||
    interval < 1000 ||
    (due !== undefined && !Number.isSafeInteger(due))
  ) {
    throw new RangeError('Invalid reminder bounds');
  }
}
function effectsOf(work, effects) {
  const saved = {};
  for (const effect of effects) {
    const key = digest(`${work}/${effect.name}`);
    if (
      !effect.name ||
      saved[key] ||
      !['started', 'done'].includes(effect.status)
    ) {
      throw new Error('Invalid migration effect');
    }
    saved[key] = {
      status: effect.status,
      value: pack(effect.value),
      externalKey: effect.key,
    };
  }
  return saved;
}
function restoreCard(row, card) {
  const { part = 0, revision = 0, closed = false } = card;
  const open = row.intents[part];
  if (
    !open?.receipt ||
    open.method !== 'sendMessage' ||
    !Number.isSafeInteger(revision) ||
    revision < 0 ||
    !answers(row, { ...open, optional: false })
  ) {
    throw new Error('Invalid imported status');
  }
  row.card = {
    open: open.id,
    revision,
    closed,
    applied: revision,
    last: open.response,
    target: open.receipt.ids[0],
  };
  open.optional = !closed;
}
function inspect(s, rows) {
  const conflicts = [],
    existing = [],
    fresh = [];
  const seen = new Set();
  for (const entry of rows) {
    const { key, fingerprint } = entry.row;
    const previous = s.rows[key]?.fingerprint ?? s.retired[key];
    if (
      seen.has(key) ||
      (previous && previous !== fingerprint) ||
      (s.rows[key] && !previous)
    ) {
      conflicts.push(key);
    } else if (previous) {
      existing.push(key);
    } else {
      fresh.push(entry);
    }
    seen.add(key);
  }
  return { fresh, existing, conflicts };
}
function apply(state, entry, now, capture) {
  const { row, update } = entry;
  capture(state, row, update, now, true);
  const saved = state.rows[row.key];
  if (saved.disposition) {
    saved.fingerprint = row.fingerprint;
    return;
  }
  Object.assign(saved, row);
  if (entry.state === 'retired') {
    state.retired[row.key] = row.fingerprint;
    delete state.rows[row.key];
    return;
  }
  if (entry.state === 'pending') {
    return;
  }
  saved.status = 'done';
  saved.finished = now;
  saved.disposition =
    entry.state === 'filtered'
      ? 'filtered'
      : saved.required && !saved.intents.some((i) => answers(saved, i))
        ? 'missing-reply'
        : 'imported';
  const chat = state.chats[row.stream];
  if (row.id && BigInt(row.id) > BigInt(chat.processed ?? 0)) {
    chat.processed = row.id;
  }
}
function importOffset(state, offset, observed, now) {
  if (offset === undefined || stalePollOffset(now - observed)) {
    return;
  }
  const expired = stalePollOffset(now - (state.offsetAt ?? state.created));
  if (state.offset === undefined || offset > state.offset || expired) {
    state.offset = offset;
    state.offsetAt = observed;
  }
}

export async function importWork(runtime, snapshot, options, capture) {
  const {
    version,
    records,
    gaps = [],
    cooldowns = [],
    offset,
    offsetAt,
    created,
  } = snapshot;
  if (
    runtime.protocol !== 'bot' ||
    version !== 1 ||
    !Array.isArray(records) ||
    !runtime.journal.stable
  ) {
    throw new Error('Unsupported migration snapshot');
  }
  if (
    [offset, offsetAt, created].some(
      (n) => n !== undefined && (!Number.isSafeInteger(n) || n < 0)
    )
  ) {
    throw new RangeError('Invalid migration cursor');
  }
  const rows = records.map((r) => prepare(runtime, r));
  const plan = (s, now, commit) => {
    const observed = offsetAt ?? created ?? now;
    if (
      (offsetAt !== undefined && offset === undefined) ||
      (offset !== undefined && observed > now)
    ) {
      throw new RangeError('Invalid migration cursor time');
    }
    const { fresh, existing, conflicts } = inspect(s, rows);
    const result = { insert: fresh.map((e) => e.row.key), existing, conflicts };
    if (conflicts.length) {
      return result;
    }
    const destination = commit ? s : { created: s.created, gaps: [] };
    if (created !== undefined) {
      destination.created = Math.min(destination.created, created);
    }
    for (const gap of gaps) {
      markGap(destination, gap.from, gap.to, gap);
    }
    if (commit) {
      for (const entry of fresh) {
        apply(s, entry, now, capture);
      }
      importOffset(s, offset, observed, now);
    }
    return result;
  };
  const preview = await runtime.tx((s, t) => plan(s, t, false));
  await runtime.pacing.importCooldowns(
    cooldowns,
    options.dryRun || !!preview.conflicts.length
  );
  if (options.dryRun || preview.conflicts.length) {
    return preview;
  }
  return runtime.tx((s, t) => plan(s, t, true));
}
export function transfer(state, from, to) {
  if (!to || typeof to !== 'string' || (state.writer ?? 'anygram') !== from) {
    return false;
  }
  if (
    state.poll ||
    Object.values(state.rows).some(
      (r) => r.lease || r.intents.some((i) => i.status === 'sending')
    )
  ) {
    throw new Error('Drain active work before handoff');
  }
  state.writer = to;
  return true;
}
