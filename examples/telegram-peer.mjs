// Resolve a single exact identity before following an account history cursor.
import { identifier, positive } from '../src/telegram-id.js';
import { canonicalValue } from '../src/requests.js';
import { samePeer } from '../src/account-message-id.js';

function signed(input) {
  const type = input?._?.replace(/^inputPeer/, '').toLowerCase();
  const id = input?.[`${type}_id`];
  const prefix = { user: '', chat: '-', channel: '-100' }[type];
  if (
    prefix === undefined ||
    !positive(String(id)) ||
    (typeof id === 'number' && !Number.isSafeInteger(id))
  ) {
    throw new TypeError('Invalid archive peer');
  }
  const value = prefix + id;
  if (
    !identifier(value) ||
    (type === 'chat' && value.startsWith('-100') && value.length > 4)
  ) {
    throw new TypeError('Ambiguous archive peer');
  }
  return value;
}

async function resolve(client, text, signal) {
  try {
    return await client.getInputEntity(text, {
      signal,
      untilEmpty: true,
      verifyUsername: true,
    });
  } catch (error) {
    if (error?.type !== 'PEER_NOT_FOUND' || !identifier(text)) {
      throw error;
    }
    // A restored string session has no entity cache. Compare exact signed IDs
    // in a bounded dialog walk, never an approximate name or title.
    for await (const dialog of client.iterDialogs({
      signal,
      limit: 10000,
      maxPages: 100,
    })) {
      const input = dialog.inputPeer ?? dialog.inputEntity;
      if (input && signed(canonicalValue(input)) === text) {
        return input;
      }
    }
    throw error;
  }
}

export async function archivePeer(client, peer, signal) {
  const text = String(peer);
  if (
    (typeof peer === 'number' && !Number.isSafeInteger(peer)) ||
    (!identifier(text) && !/^@[a-z0-9_]{1,32}$/i.test(text))
  ) {
    throw new TypeError('Invalid archive peer');
  }
  if (typeof client.getInputEntity !== 'function') {
    // A host may supply a pre-scoped, read-only iterator (no peer resolver).
    if (!identifier(text)) {
      throw new TypeError('Unresolved archive peer');
    }
    return { input: peer, source: text, view: (row) => row };
  }
  const input = await resolve(client, text, signal);
  const identity = canonicalValue(input);
  const source = signed(identity);
  if (identifier(text) && source !== text) {
    throw new TypeError('Wrong archive peer');
  }
  return {
    input,
    source,
    view(row) {
      const message = canonicalValue(row);
      if (
        message.peer_id?._ !== identity._.replace(/^inputPeer/, 'peer') ||
        !samePeer(identity, message.peer_id)
      ) {
        throw new TypeError('Wrong history peer');
      }
      return message;
    },
  };
}
