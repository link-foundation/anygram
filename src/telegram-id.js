export function identifier(id) {
  return (
    typeof id === 'string' &&
    /^-?[1-9]\d{0,18}$/.test(id) &&
    BigInt.asIntN(64, BigInt(id)) === BigInt(id)
  );
}

export function positive(id) {
  return identifier(id) && !id.startsWith('-');
}

// https://core.telegram.org/api/bots/ids. A Bot API dialog ID is an
// arithmetic offset, even for channels with fewer than ten digits.
export function broadcastId(id) {
  return (
    Number.isSafeInteger(id) && id >= -1997852516352 && id <= -1000000000001
  );
}

export function channelDialogId(peer) {
  const id = peer?.channel_id;
  if (peer?._ !== 'peerChannel' || !positive(String(id))) {
    return;
  }
  const dialog = -1000000000000 - Number(id);
  if (broadcastId(dialog)) {
    return dialog;
  }
}
