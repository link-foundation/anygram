import { suppliedSource, byteChunks } from '../src/input-file.js';

// Meta Sovereign's seven choices, applied to normalized MTProto objects.
const keys = new Set([
  'photos',
  'videos',
  'roundVideo',
  'voice',
  'gifs',
  'stickers',
  'files',
]);

export function selectMedia(value) {
  if (value === 'all' || value === 'none') {
    return value;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Invalid media selection');
  }
  const selected = new Set();
  for (const [name, enabled] of Object.entries(value)) {
    if (!keys.has(name) || typeof enabled !== 'boolean') {
      throw new TypeError('Invalid media selection');
    }
    if (enabled) {
      selected.add(name);
    }
  }
  return selected.size ? selected : 'none';
}

function documentKind({ attributes = [], mime_type: mime = '' }) {
  const attribute = (name) => attributes.find((item) => item?._ === name);
  if (attribute('documentAttributeAnimated')) {
    return 'gifs';
  }
  if (attribute('documentAttributeAudio')?.voice === true) {
    return 'voice';
  }
  if (mime.startsWith('video/')) {
    return attribute('documentAttributeVideo')?.round_message === true
      ? 'roundVideo'
      : 'videos';
  }
  if (
    mime === 'application/x-tgsticker' ||
    (mime === 'image/webp' && attribute('documentAttributeSticker'))
  ) {
    return 'stickers';
  }
  return 'files';
}

function category(media) {
  if (media._ === 'messageMediaPhoto') {
    return 'photos';
  }
  if (media._ === 'messageMediaDocument' && media.document?._ === 'document') {
    return documentKind(media.document);
  }
}

export function mediaWriter(request, download, signal, save, job) {
  if (request.media === 'none') {
    return;
  }
  const maxBytes = request.sizeLimitMb * 1024 * 1024;
  return async (message, id) => {
    signal.throwIfAborted();
    const { media } = message;
    const name = `media-${id}.bin`;
    try {
      if (request.media !== 'all' && !request.media.has(category(media))) {
        return 'excluded';
      }
      const declared =
        media._ === 'messageMediaDocument' ? media.document?.size : undefined;
      const size = declared === undefined ? undefined : Number(declared);
      if (size !== undefined && (!Number.isSafeInteger(size) || size <= 0)) {
        throw new RangeError('Invalid document size');
      }
      if (size > maxBytes) {
        return 'oversize';
      }
      const bytes = await suppliedSource(
        () => download(message, { maxBytes, signal }),
        signal
      );
      await save(name, bounded(bytes, size, maxBytes, signal));
      return name;
    } catch {
      signal.throwIfAborted();
      job.mediaFailures++;
      return 'failed';
    }
  };
}

async function* bounded(source, expected, maxBytes, signal) {
  let size = 0;
  if (!(source instanceof Uint8Array || source?.[Symbol.asyncIterator])) {
    throw new TypeError('Invalid export stream');
  }
  const input = source instanceof Uint8Array ? [source] : source;
  for await (const bytes of byteChunks(input, expected ?? maxBytes, signal)) {
    size += bytes.length;
    yield bytes;
  }
  if (!size || (expected !== undefined && size !== expected)) {
    throw new RangeError('Incomplete export');
  }
}
