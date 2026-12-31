import { accountCollection, collectionCount } from './account-collections.js';
import { samePeerId } from './account-message-id.js';
import { TelegramError } from './errors.js';
import { canonicalValue, schemaDefinition } from './requests.js';

function invalid() {
  throw new TelegramError('Invalid participant response');
}
function userKey(id) {
  if (
    !samePeerId(id, id) ||
    BigInt(id) <= 0n ||
    BigInt(id) > 0x7fffffffffffffffn
  ) {
    invalid();
  }
  return String(BigInt(id));
}

// Users can include inviters and moderators. Only emit users referenced by a row.
function* joinUsers(rows, users) {
  if (!Array.isArray(users)) {
    invalid();
  }
  const byId = new Map();
  for (const user of users) {
    const key = userKey(user.id);
    if (byId.has(key)) {
      invalid();
    }
    byId.set(key, user);
  }
  for (const participant of rows) {
    if (participant.peer && participant.peer._ !== 'peerUser') {
      continue;
    }
    const user = byId.get(
      userKey(participant.user_id ?? participant.peer?.user_id)
    );
    if (user?._ !== 'user') {
      invalid();
    }
    yield { ...user, participant };
  }
}

function matches(user, search) {
  const name = [user.first_name, user.last_name].filter(Boolean).join(' ');
  return [name, user.username ?? ''].some((value) =>
    value.toLowerCase().includes(search.toLowerCase())
  );
}

async function localParticipants(operations, input, options) {
  if (input._ !== 'inputPeerChat') {
    return [await operations.getEntity(input, options)];
  }
  const result = await operations.rpc(
    'messages.getFullChat',
    { chat_id: input.chat_id },
    options
  );
  const group = result?.full_chat;
  const data = group?.participants;
  if (data?._ === 'chatParticipantsForbidden') {
    throw new TelegramError('Group participants are hidden', {
      type: 'CHAT_PARTICIPANTS_FORBIDDEN',
    });
  }
  if (
    data?._ !== 'chatParticipants' ||
    !samePeerId(input.chat_id, group.id) ||
    !samePeerId(group.id, data.chat_id) ||
    !Array.isArray(data.participants)
  ) {
    invalid();
  }
  return [...joinUsers(data.participants, result.users)];
}

const bounded = (value, min, max) =>
  Number.isInteger(value) && value >= min && value <= max;
function limits(limit, offset, pageSize, maxPages) {
  if (
    !(limit === Infinity || bounded(limit, 0, Number.MAX_SAFE_INTEGER)) ||
    !bounded(offset, 0, 0x7fffffff) ||
    !bounded(pageSize, 1, 200) ||
    !bounded(maxPages, 1, 10000)
  ) {
    throw new RangeError('Invalid participant pagination limits');
  }
}

function settings({
  limit = Infinity,
  offset = 0,
  pageSize = 200,
  maxPages = 1000,
  search = '',
  filter,
  ...options
}) {
  limits(limit, offset, pageSize, maxPages);
  if (typeof search !== 'string') {
    throw new TypeError('Expected participant search text');
  }
  const selected = canonicalValue(filter ?? undefined);
  if (
    selected !== undefined &&
    schemaDefinition(selected._)?.type !== 'ChannelParticipantsFilter'
  ) {
    throw new TypeError('Invalid channel participant filter');
  }
  return {
    limit,
    offset,
    pageSize,
    maxPages,
    search,
    filter: selected,
    options,
  };
}

async function channelPage(
  operations,
  input,
  { options, filter, search },
  cursor,
  requested
) {
  if (cursor > 0x7fffffff) {
    throw new RangeError('Participant offset overflow');
  }
  const result = await operations.rpc(
    'channels.getParticipants',
    {
      channel: operations.channel(input),
      filter: filter ?? { _: 'channelParticipantsSearch', q: search },
      limit: requested,
      offset: cursor,
      hash: 0n,
    },
    options
  );
  options.signal?.throwIfAborted();
  const rows = result?.participants;
  if (
    result?._ !== 'channels.channelParticipants' ||
    !Array.isArray(rows) ||
    rows.length > requested ||
    !Array.isArray(result.users)
  ) {
    invalid();
  }
  return result;
}
async function* channelUsers(context, input, params, total) {
  const { limit, offset, pageSize, maxPages, search, filter, options } = params;
  const seen = new Set();
  let cursor = offset;
  let remaining = limit;
  for (let page = 0; page < maxPages; page++) {
    const requested = Math.min(pageSize, remaining || 1);
    const result = await channelPage(
      context.operations,
      input,
      params,
      cursor,
      requested
    );
    const { participants: rows } = result;
    const count = collectionCount(result, 'participants');
    if (page === 0) {
      total?.(count);
    }
    if (!rows.length || !remaining) {
      return;
    }
    const before = seen.size;
    let visible = 0;
    for (const user of joinUsers(rows, result.users)) {
      options.signal?.throwIfAborted();
      visible++;
      const key = userKey(user.id);
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      if (filter && !matches(user, search)) {
        continue;
      }
      yield context.wrap(user);
      if (--remaining === 0) {
        return;
      }
    }
    if (visible && seen.size === before) {
      throw new TelegramError('Participant page did not advance');
    }
    cursor += rows.length;
  }
  throw new TelegramError('Participant page limit reached');
}

async function* list(context, peer, params, total) {
  const { operations, wrap } = context;
  const config = settings(params);
  const { limit, offset, search, filter, options } = config;
  const { signal } = options;
  signal?.throwIfAborted();
  if (limit === 0 && !total) {
    return;
  }
  const input = await operations.resolvePeer(peer, options);
  if (!['inputPeerChannel', 'inputPeerChannelFromMessage'].includes(input._)) {
    if (filter) {
      throw new TypeError('Participant filters require a channel');
    }
    const users = await localParticipants(operations, input, options);
    signal?.throwIfAborted();
    total?.(users.length);
    for (const user of users
      .filter((user) => matches(user, search))
      .slice(offset, offset + limit)) {
      signal?.throwIfAborted();
      yield wrap(user);
    }
    return;
  }
  yield* channelUsers(context, input, config, total);
}

export function participantMethods(context) {
  return {
    iterParticipants(peer, params = {}) {
      return list(context, peer, params);
    },
    async getParticipants(peer, params = {}) {
      const users = accountCollection([], 0);
      for await (const user of list(context, peer, params, (count) => {
        users.total = count;
      })) {
        users.push(user);
      }
      return users;
    },
  };
}
