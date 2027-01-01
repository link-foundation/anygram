// A read-only migration boundary for history-to-markdown and chat-users.
// The host resolves an authorized peer and owns the protected output directory.
import { encodeCompact } from 'lino-objects-codec';
import { positive } from '../src/telegram-id.js';
import { archivePeer } from './telegram-peer.mjs';
import { digest } from '../src/journal.js';

function exact(id) {
  if (typeof id === 'number' && !Number.isSafeInteger(id)) {
    throw new RangeError('Imprecise identifier');
  }
  if (!positive(String(id))) {
    throw new RangeError('Invalid identifier');
  }
  return String(id);
}

function usersOf(message) {
  const users = new Map();
  const track = (id, source) => {
    if (id !== undefined) {
      const key = exact(id);
      users.set(source + key, { id: key, source });
    }
  };
  track(message.from_id?.user_id, 'author');
  for (const entity of message.entities ?? []) {
    track(entity.user_id?.user_id ?? entity.user_id, 'mention');
  }
  track(message.fwd_from?.from_id?.user_id, 'forward');
  if (
    message.media?._ === 'messageMediaContact' &&
    String(message.media.user_id) !== '0'
  ) {
    track(message.media.user_id, 'contact');
  }
  membership(message, track);
  return [...users.values()];
}

function membership(message, track) {
  const action = message.action;
  if (
    ['messageActionChatAddUser', 'messageActionChatCreate'].includes(action?._)
  ) {
    for (const id of action.users) {
      track(id, 'joined');
    }
  }
  if (action?._ === 'messageActionChatDeleteUser') {
    track(action.user_id, 'left');
  }
  if (
    [
      'messageActionChatJoinedByLink',
      'messageActionChatJoinedByRequest',
    ].includes(action?._)
  ) {
    track(message.from_id?.user_id, 'joined');
  }
}

function project(message) {
  if (!Number.isSafeInteger(message.date) || message.date < 0) {
    throw new TypeError('Missing timestamp');
  }
  const reply = message.reply_to?.reply_to_msg_id;
  return {
    id: exact(message.id),
    timestamp: new Date(message.date * 1000).toISOString(),
    text: message.message ?? '',
    users: usersOf(message),
    ...(message.edit_date && {
      edited: new Date(message.edit_date * 1000).toISOString(),
    }),
    ...(reply && { reply: exact(reply) }),
    ...(message.fwd_from && { forwarded: true }),
    ...(message.media && { media: message.media._ ?? 'unknown' }),
  };
}

function checkArchiveOptions(limit, full, gapHours) {
  if (!Number.isFinite(gapHours) || gapHours < 0.01 || gapHours > 168) {
    throw new RangeError('Invalid gap');
  }
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 10000 ||
    typeof full !== 'boolean'
  ) {
    throw new RangeError('Invalid archive options');
  }
}
function summarize(rows, boundary, source) {
  const users = new Map();
  for (const message of rows) {
    for (const { id, source } of message.users) {
      const evidence = users.get(id) ?? [];
      evidence.push({ message: message.id, source });
      users.set(id, evidence);
    }
  }
  return {
    boundary,
    source,
    completeMembership: false,
    rows,
    users: Array.from(users, ([id, evidence]) => ({ id, evidence })),
  };
}

async function attachMedia(item, message, media) {
  if (item.media && media) {
    item.download = await media(message, item.id);
  }
}

function inRange(item, from, to) {
  const day = item.timestamp.slice(0, 10);
  return (!from || day >= from) && (!to || day <= to);
}

function deleted(row) {
  return row === undefined || row._ === 'messageEmpty';
}

function separated(previous, date, full, gapHours) {
  if (previous === undefined) {
    return false;
  }
  if (previous < date) {
    throw new Error('History out of order');
  }
  return !full && previous - date >= gapHours * 3600;
}

export async function archive(
  client,
  peer,
  {
    full = false,
    limit = 1000,
    signal,
    progress,
    gapHours = 4,
    from,
    to,
    media,
  } = {}
) {
  checkArchiveOptions(limit, full, gapHours);
  const rows = [];
  let previous;
  let boundary = 'visible-end';
  const seen = new Set();
  let scanned = 0;
  signal?.throwIfAborted();
  const target = await archivePeer(client, peer, signal);
  for await (const row of client.iterMessages(target.input, {
    untilEmpty: true,
    includeEmpty: true,
    limit: limit + 1,
    signal,
  })) {
    signal?.throwIfAborted();
    if (++scanned > limit) {
      boundary = 'limit';
      break;
    }
    if (deleted(row)) {
      continue;
    }
    const message = target.view(row);
    const item = project(message);
    if (seen.has(item.id)) {
      continue;
    }
    if (separated(previous, message.date, full, gapHours)) {
      boundary = 'gap';
      break;
    }
    previous = message.date;
    seen.add(item.id);
    if (!inRange(item, from, to)) {
      continue;
    }
    item.source_chat = target.source;
    await attachMedia(item, message, media);
    rows.push(item);
    await progress?.(rows.length);
  }
  signal?.throwIfAborted();
  rows.reverse();
  return summarize(rows, boundary, target.source);
}

function escapeText(text) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

export function renderArchive(data, format = 'lino', partSize = 500) {
  if (!Number.isSafeInteger(partSize) || partSize < 1) {
    throw new RangeError('Invalid part size');
  }
  if (format === 'lino') {
    return [encodeCompact({ obj: data })];
  }
  if (format === 'json') {
    return [JSON.stringify(data)];
  }
  if (!['html', 'md'].includes(format)) {
    throw new TypeError('Unknown format');
  }
  const parts = [];
  for (let i = 0; i < data.rows.length; i += partSize) {
    const body = data.rows.slice(i, i + partSize).map((m) => {
      const label = `${m.timestamp} #${m.id}`;
      return format === 'html'
        ? `<p>${label}</p><pre>${escapeText(m.text)}</pre>`
        : `${label}\n\n    ${m.text.replace(/\r\n?|\n/g, '\n    ')}`;
    });
    if (i + partSize < data.rows.length) {
      const next = `part-${parts.length + 2}.${format}`;
      body.push(
        format === 'html' ? `<a href="${next}">Next</a>` : `[Next](${next})`
      );
    }
    parts.push(body.join('\n\n'));
  }
  return parts;
}

// A preview is bound to one account and an explicit, reviewed list of IDs.
// Never infer permission to contact a user from membership or a mention.
export async function previewContacts(
  store,
  account,
  visible,
  selected,
  now = Date.now()
) {
  const ids = Array.from(new Set(selected.map(exact))).sort();
  const known = new Set(visible.users.map((user) => user.id));
  if (!ids.length || ids.length > 100 || !ids.every((id) => known.has(id))) {
    throw new RangeError('Invalid recipient scope');
  }
  const value = { account: exact(account), ids, expires: now + 300000 };
  if (visible.source !== undefined) {
    value.source = visible.source;
  }
  const key = digest(JSON.stringify(value));
  await store.transaction(contactKey(account), (state) => {
    if (state.status === 'uncertain') {
      throw new Error('Reconcile previous contact changes');
    }
    if (
      state.status === 'verified' &&
      state.preview &&
      digest(JSON.stringify(state.preview)) === key
    ) {
      return;
    }
    state.preview = value;
    state.status = 'open';
  });
  return { key, ...value };
}

const contactKey = (account) => digest(`contacts/${exact(account)}`);
function preview(state, account, key) {
  const p = state.preview;
  if (!p || p.account !== exact(account) || digest(JSON.stringify(p)) !== key) {
    throw new Error('Unknown preview');
  }
  return Object.freeze({ ...p, ids: Object.freeze([...p.ids]) });
}

export async function confirmContacts(
  store,
  account,
  key,
  { confirm, apply, inspect, now = Date.now() }
) {
  const reading = typeof inspect === 'function';
  if (
    confirm !== true ||
    (reading ? apply !== undefined : typeof apply !== 'function')
  ) {
    throw new TypeError('Confirmation required');
  }
  const pending = await store.transaction(contactKey(account), (state) => {
    const p = preview(state, account, key);
    if (state.status === 'verified') {
      return { status: 'verified' };
    }
    if (reading) {
      if (state.status !== 'uncertain') {
        throw new Error('No submission to inspect');
      }
      return p;
    }
    if (state.status === 'uncertain') {
      return { status: 'uncertain' };
    }
    if (state.status !== 'open' || p.expires <= now) {
      throw new Error('Expired preview');
    }
    state.status = 'uncertain';
    return p;
  });
  if (pending.status) {
    return pending.status;
  }
  const observed = await (inspect ?? apply)(
    Object.freeze(pending.ids),
    key,
    Object.freeze(pending)
  );
  if (
    !Array.isArray(observed) ||
    JSON.stringify(observed.map(exact).sort()) !== JSON.stringify(pending.ids)
  ) {
    return 'uncertain';
  }
  await store.transaction(contactKey(account), (state) => {
    preview(state, account, key);
    if (!['verified', 'uncertain'].includes(state.status)) {
      throw new Error('Unexpected contact state');
    }
    state.status = 'verified';
  });
  return 'verified';
}
