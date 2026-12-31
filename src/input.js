import { abortable } from './cancellation.js';

function checkLength(valid) {
  if (!valid) {
    throw new TypeError('Invalid input length');
  }
}

export async function withReader(stream, signal, read) {
  signal.throwIfAborted();
  if (stream?.isTTY || typeof stream?.[Symbol.asyncIterator] !== 'function') {
    throw new TypeError('Expected a non-interactive input stream');
  }
  const reader = stream[Symbol.asyncIterator]();
  try {
    return await read(reader);
  } finally {
    // A pending next() may keep a generator's return() waiting indefinitely.
    await abortable(reader.return?.(), signal);
  }
}

export function input(stream, max, signal, check = checkLength) {
  return withReader(stream, signal, async (reader) => {
    const parts = [];
    let size = 0;
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await abortable(reader.next(), signal);
      if (done) {
        break;
      }
      size += Buffer.byteLength(value);
      check(size <= max, 'request-too-large');
      parts.push(Buffer.from(value));
    }
    check(size > 0, 'empty-request');
    return new globalThis.TextDecoder('utf-8', { fatal: true }).decode(
      Buffer.concat(parts)
    );
  });
}
