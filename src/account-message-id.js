export function accountMessageId(message) {
  const id = message && typeof message === 'object' ? message.id : message;
  if (!Number.isSafeInteger(id) || id < 1 || id > 0x7fffffff) {
    throw new RangeError('Message IDs must be positive 32-bit integers');
  }
  return id;
}

const exactPeerId = (id) =>
  typeof id === 'bigint' ||
  (typeof id === 'number' && Number.isSafeInteger(id)) ||
  (typeof id === 'string' && /^-?\d+$/.test(id));

export const samePeerId = (left, right) =>
  exactPeerId(left) && exactPeerId(right) && BigInt(left) === BigInt(right);

// MTProto shares numeric IDs across user, basic group and channel spaces.
// A peer constructor must carry its own typed ID. Entity constructors
// instead use the generic id field. Never prefer one conflicting alias.
function kindOf(name) {
  return typeof name === 'string'
    ? name
        .replace(/^(input)?peer/i, '')
        .replace(/FromMessage$/i, '')
        .toLowerCase()
    : undefined;
}

function typedPeer(peer, kind) {
  let id;
  for (const name of ['user', 'chat', 'channel']) {
    for (const value of [peer[`${name}_id`], peer[`${name}Id`]]) {
      if (value === undefined) {
        continue;
      }
      if (
        (kind && kind !== name) ||
        !exactPeerId(value) ||
        (id !== undefined && String(id) !== String(value))
      ) {
        return;
      }
      kind = name;
      id = value;
    }
  }
  return { id, kind };
}

function peerIdentity(peer) {
  if (!peer || typeof peer !== 'object') {
    return { id: peer };
  }
  const tag = peer._ ?? peer.className;
  const kind = kindOf(tag);
  if (
    (tag !== undefined && !kind) ||
    (peer.className !== undefined && kindOf(peer.className) !== kind)
  ) {
    return;
  }
  const typed = typedPeer(peer, kind);
  if (!typed) {
    return;
  }
  const { id } = typed;
  if (id === undefined && /^(input)?peer/i.test(tag)) {
    return;
  }
  if (id !== undefined && peer.id !== undefined && !samePeerId(id, peer.id)) {
    return;
  }
  return { id: id ?? peer.id, kind: typed.kind };
}

export function peerId(peer) {
  return peerIdentity(peer)?.id;
}

export function samePeer(a, b) {
  const left = peerIdentity(a);
  const right = peerIdentity(b);
  return (
    exactPeerId(left?.id) &&
    exactPeerId(right?.id) &&
    String(left.id) === String(right.id) &&
    (!left.kind || !right.kind || left.kind === right.kind)
  );
}
