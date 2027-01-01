// Inputs are validated at the platform boundary. Keep this subset portable.
export function newer(revision, previous) {
  return revision > previous;
}

export function inWindow(sample, now, width) {
  return sample > now - width;
}

export function validMessageId(messageId) {
  return messageId > 0;
}

export function retryMilliseconds(seconds) {
  return seconds * 1000;
}

export function nextOffset(updateId) {
  return updateId + 1;
}

export function revoked(code) {
  return code === 401 || code === 403;
}

export function flood(code) {
  return code === 420 || code === 429;
}

export function serverFailure(code) {
  return code >= 500;
}

export function validBotId(id) {
  return id > 0 && id <= 4503599627370495;
}

export function serverMessageId(id) {
  return id > 0 && id <= 2147483647;
}

export function validIntentSize(units) {
  return units > 0 && units <= 128;
}

export function validReactionSize(units) {
  return units > 0 && units <= 32;
}

export function validTextSize(units) {
  return units > 0 && units <= 4096;
}

export function fitsChunk(used, size, limit) {
  return used >= 0 && limit >= used && size >= 0 && size <= limit - used;
}

export function validRecordSize(size) {
  return size > 0 && size <= 4194304;
}

export function validRecordShape(depth, nodes) {
  return depth >= 0 && depth <= 128 && nodes >= 0 && nodes <= 65536;
}

export function validRecordDepth(depth) {
  return depth >= 0 && depth <= 48;
}

export function stalePollOffset(elapsed) {
  return elapsed >= 86400000;
}

export function validProviderStatus(status, code) {
  return (
    status === 200 ||
    (status >= 500 && status < 600) ||
    (status === code && status >= 400 && status < 500)
  );
}

export function validProviderFailure(code, seconds) {
  return code >= 400 && code < 600 && seconds >= 0 && seconds <= 2147483647;
}

export function validBotResult(kind, id) {
  return (
    (kind === id && id > 0 && id <= 5) ||
    (kind === 6 && (id === 1 || id === 4)) ||
    (kind === 7 && id === 4)
  );
}

export function validAlbumSize(size) {
  return size >= 2 && size <= 10;
}

export function validEditTarget(inline, chat, message) {
  return (
    (inline === 1 && chat === 0 && message === 0) ||
    (inline === 0 && chat === 1 && message > 0 && message <= 2147483647)
  );
}

export function validMessageBatchSize(size) {
  return size >= 1 && size <= 100;
}

export function validReplyTarget(expected, observed, created, sameChat) {
  return (
    expected > 0 &&
    expected <= 2147483647 &&
    observed === expected &&
    (sameChat === 0 || (sameChat === 1 && created !== expected))
  );
}

export function userDialog(id) {
  return id > 0 && id <= 1099511627775;
}

export function basicDialog(id) {
  return id >= -999999999999 && id < 0;
}

export function channelDialog(id) {
  return id >= -1997852516352 && id <= -1000000000001;
}

export function monoforumDialog(id) {
  return id >= -4000000000000 && id <= -2002147483649;
}
