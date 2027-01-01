import {
  basicDialog,
  channelDialog,
  monoforumDialog,
  userDialog,
} from './portable.js';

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
  return Number.isSafeInteger(id) && channelDialog(id);
}

export function dialogKind(raw) {
  const id = Number(raw);
  if (!Number.isSafeInteger(id)) {
    return;
  }
  if (userDialog(id)) {
    return 'user';
  }
  if (basicDialog(id)) {
    return 'chat';
  }
  if (channelDialog(id) || monoforumDialog(id)) {
    return 'channel';
  }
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
