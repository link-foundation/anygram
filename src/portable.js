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
