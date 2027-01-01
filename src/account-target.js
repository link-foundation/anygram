import { peerId, samePeer } from './account-message-id.js';
import { TelegramError } from './errors.js';
import { broadcastId, positive } from './telegram-id.js';

export function requireMatch(valid) {
  if (!valid) {
    throw new TelegramError('Could not verify the selected message', {
      type: 'MESSAGE_MISMATCH',
    });
  }
}

// Use Telegram's arithmetic dialog IDs here. Legacy SDK shorthand would
// otherwise interpret a basic group such as -1007 as channel 7.
function dialogPeer(id) {
  if (id > 0n && id <= 1099511627775n) {
    return { _: 'peerUser', user_id: id };
  }
  if (id < 0n && id > -1000000000000n) {
    return { _: 'inputPeerChat', chat_id: -id };
  }
  if (
    broadcastId(Number(id)) ||
    (id >= -4000000000000n && id <= -2002147483649n)
  ) {
    return { _: 'peerChannel', channel_id: -1000000000000n - id };
  }
  throw new RangeError('Unsupported dialog ID');
}

export function checkLookup(entity, peer, chat) {
  requireMatch(
    ['user', 'chat', 'channel'].includes(entity?._) &&
      entity.id !== undefined &&
      !entity.deleted &&
      !entity.deactivated &&
      samePeer(entity, peer)
  );
  if (chat.startsWith('@')) {
    const name = chat.slice(1).toLowerCase();
    const matches = (value) =>
      typeof value === 'string' && value.toLowerCase() === name;
    requireMatch(
      matches(entity.username) ||
        (Array.isArray(entity.usernames) &&
          entity.usernames.some(
            (row) =>
              row?._ === 'username' &&
              row.active === true &&
              matches(row.username)
          ))
    );
  }
}

// A public name can change owners between two calls. Use one RPC response
// for both the peer reference and the entity that supplies its access hash.
export function usernameEntity(result, username) {
  const { peer, users, chats } = result ?? {};
  const user = peer?._ === 'peerUser';
  requireMatch(user || peer?._ === 'peerChannel');
  const rows = user ? users : chats;
  requireMatch(Array.isArray(rows));
  const matches = rows.filter((row) => samePeer(row, peer));
  requireMatch(matches.length === 1);
  const [entity] = matches;
  requireMatch(positive(String(entity.id)));
  checkLookup(entity, peer, `@${username}`);
  return entity;
}

export async function resolve(client, chat, me, signal) {
  if (chat.startsWith('@')) {
    return client.getInputEntity(chat, { signal, verifyUsername: true });
  }
  if (chat === String(me.id)) {
    return { _: 'inputPeerSelf' };
  }
  const expected = dialogPeer(BigInt(chat));
  if (expected._ === 'inputPeerChat') {
    return expected;
  }
  try {
    const input = await client.getInputEntity(expected, { signal });
    requireMatch(samePeer(expected, input));
    return input;
  } catch (error) {
    if (error?.type !== 'PEER_NOT_FOUND') {
      throw error;
    }
    // A restored string session has no cached access hashes.
    for await (const { inputPeer } of client.iterDialogs({
      limit: 10000,
      maxPages: 100,
      signal,
    })) {
      signal.throwIfAborted();
      if (samePeer(inputPeer, expected)) {
        return inputPeer;
      }
    }
    throw error;
  }
}

export function identity(input, me) {
  if (input?._ === 'inputPeerSelf') {
    return { _: 'peerUser', user_id: me.id };
  }
  const kind = /^inputPeer(User|Chat|Channel)(?:FromMessage)?$/.exec(
    input?._
  )?.[1];
  requireMatch(
    kind &&
      peerId(input) !== undefined &&
      positive(String(input[`${kind.toLowerCase()}_id`]))
  );
  return input;
}

export function matchesMessage(row, peer, id) {
  return (
    ['message', 'messageService'].includes(row?._) &&
    row.id === id &&
    ['peerUser', 'peerChat', 'peerChannel'].includes(row.peer_id?._) &&
    samePeer(row.peer_id, peer)
  );
}

export async function readMessage(client, chat, peer, id, signal) {
  const rows = await client.getMessages(chat, { ids: [id], signal });
  signal.throwIfAborted();
  const row = rows?.[0];
  requireMatch(
    Array.isArray(rows) && rows.length === 1 && matchesMessage(row, peer, id)
  );
  return row;
}
