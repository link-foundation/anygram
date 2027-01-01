import { TelegramError, setupFailure } from './errors.js';
import { joinBytes } from './bytes.js';
import { fitsChunk } from './portable.js';

export function validateTimeout(timeout) {
  if (!Number.isFinite(timeout) || timeout <= 0 || timeout > 2147483647) {
    throw new RangeError('timeout must be positive and at most 2147483647 ms');
  }
}

export function createRequestScope({ signal, timeout }, timeoutReason) {
  validateTimeout(timeout);
  const controller = new globalThis.AbortController();
  const timer = globalThis.setTimeout(
    () => controller.abort(timeoutReason),
    timeout
  );
  return {
    controller,
    signal: signal
      ? globalThis.AbortSignal.any([signal, controller.signal])
      : controller.signal,
    dispose: () => globalThis.clearTimeout(timer),
  };
}

export function validateByteLimit(maxBytes) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new RangeError('maxBytes must be a nonnegative safe integer');
  }
}

const tooLarge = () =>
  new TelegramError('HTTP response exceeds byte limit', {
    type: 'RESPONSE_TOO_LARGE',
  });

function checkContentLength(response, maxBytes) {
  const advertised = response.headers.get('content-length');
  if (advertised && /^\d+$/.test(advertised) && BigInt(advertised) > maxBytes) {
    response.body?.cancel().catch(() => {});
    throw tooLarge();
  }
}

/** Consume finite bytes and release the reader on every exit path. */
export async function readResponseBytes(response, { maxBytes, signal }) {
  const chunks = [];
  try {
    const length = await streamResponse(
      response,
      { maxBytes, signal },
      (chunk) => {
        chunks.push(chunk);
      }
    );
    return joinBytes(chunks, length);
  } catch (error) {
    // A failed reader cannot prove that the POST never reached the server.
    if (setupFailure(error?.cause?.code ?? error?.code)) {
      throw new TelegramError('HTTP response interrupted', {
        type: 'NETWORK_ERROR',
      });
    }
    throw error;
  }
}

function checkResponse(response, maxBytes, signal) {
  validateByteLimit(maxBytes);
  if (signal?.aborted) {
    response.body?.cancel().catch(() => {});
    signal.throwIfAborted();
  }
  checkContentLength(response, maxBytes);
}

export async function streamResponse(response, { maxBytes, signal }, consume) {
  checkResponse(response, maxBytes, signal);
  if (!response.body) {
    return 0;
  }
  const reader = response.body.getReader();
  let finished = false;
  const cancel = () => {
    reader.cancel().catch(() => {});
  };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    let length = 0;
    for (let reads = 0; ; reads++) {
      signal?.throwIfAborted();
      if (reads >= 100000) {
        throw new TelegramError('HTTP response exceeds chunk limit', {
          type: 'RESPONSE_TOO_LARGE',
        });
      }
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      if (done) {
        finished = true;
        return length;
      }
      if (!(value instanceof Uint8Array)) {
        throw new TypeError('HTTP body must yield bytes');
      }
      if (!fitsChunk(length, value.byteLength, maxBytes)) {
        throw tooLarge();
      }
      if (value.byteLength) {
        length += value.byteLength;
        await consume(new Uint8Array(value), signal);
      }
    }
  } finally {
    if (!finished) {
      cancel();
    }
    signal?.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}
