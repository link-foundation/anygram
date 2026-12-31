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

export function peerId(peer) {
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

// User, group and channel ID spaces overlap. Accept both SDK and TL spelling.
function peerKind(peer) {
  const tag = (peer?._ ?? peer?.className)
    ?.replace(/^(input)?peer/i, '')
    .replace(/FromMessage$/i, '')
    .toLowerCase();
  const kinds = ['user', 'chat', 'channel'].filter(
    (name) =>
      peer?.[`${name}_id`] !== undefined || peer?.[`${name}Id`] !== undefined
  );
  if (kinds.length > 1 || (tag && kinds.length && tag !== kinds[0])) {
    return false;
  }
  return tag ?? kinds[0];
}

export function samePeer(a, b) {
  const x = peerId(a);
  const y = peerId(b);
  if (!exactPeerId(x) || !exactPeerId(y) || String(x) !== String(y)) {
    return false;
  }
  const left = peerKind(a);
  const right = peerKind(b);
  return (
    left !== false && right !== false && (!left || !right || left === right)
  );
}
