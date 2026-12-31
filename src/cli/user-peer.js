import { samePeer } from '../account-message-id.js';
import { TelegramError } from '../errors.js';
import { broadcastId, positive } from '../telegram-id.js';

function requireMatch(valid) {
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

async function resolve(client, chat, me, signal) {
  if (chat.startsWith('@')) {
    return client.getInputEntity(chat, { signal });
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

function identity(input, me) {
  if (input?._ === 'inputPeerSelf') {
    return { _: 'peerUser', user_id: me.id };
  }
  const kind = /^inputPeer(User|Chat|Channel)(?:FromMessage)?$/.exec(
    input?._
  )?.[1];
  requireMatch(kind && positive(String(input[`${kind.toLowerCase()}_id`])));
  return input;
}

async function readMessage(client, chat, peer, id, signal) {
  const rows = await client.getMessages(chat, { ids: [id], signal });
  signal.throwIfAborted();
  const row = rows?.[0];
  requireMatch(
    Array.isArray(rows) &&
      rows.length === 1 &&
      ['message', 'messageService'].includes(row?._) &&
      row.id === id &&
      ['peerUser', 'peerChat', 'peerChannel'].includes(row.peer_id?._) &&
      samePeer(row.peer_id, peer)
  );
  return row;
}

export async function userAction(client, o, me, signal, act) {
  const chat = await resolve(client, o.chat, me, signal);
  const peer = identity(chat, me);
  signal.throwIfAborted();
  if (['reply', 'edit', 'delete'].includes(o.command)) {
    // messages.getMessages and messages.deleteMessages can both address
    // account-wide IDs without sending the selected peer to Telegram.
    await readMessage(client, chat, peer, o.message, signal);
  }
  signal.throwIfAborted();
  const result = await act(client, { ...o, chat }, signal);
  if (o.command === 'delete') {
    requireMatch(
      result?._ === 'messages.affectedMessages' &&
        Number.isSafeInteger(result.pts) &&
        result.pts >= 0 &&
        Number.isSafeInteger(result.pts_count) &&
        result.pts_count > 0
    );
  }
  return result;
}
