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

export function serverMessageId(id) {
  return id > 0 && id <= 2147483647;
}

export function validIntentSize(units) {
  return units > 0 && units <= 128;
}

export function validTextSize(units) {
  return units > 0 && units <= 4096;
}

export function fitsChunk(received, size, limit) {
  return (
    received >= 0 && limit >= received && size >= 0 && size <= limit - received
  );
}
