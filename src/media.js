import { TelegramError, UnsupportedError } from './errors.js';
import { photoVariant, photoBytes, sameAttachment } from './account-file.js';
import { samePeer } from './account-message-id.js';
import { randomId } from './random.js';
import { joinBytes } from './bytes.js';
import { PART_SIZE, withFileSource, uploadSource } from './file-source.js';
import { accountTextOptions, accountSendOptions } from './account-text.js';
import { fileCaption, albumCaptions } from './media-text.js';
import { mediaSettings, reusableMediaFlags } from './media-options.js';
import {
  uploadEncryptedFile,
  downloadEncryptedFile,
  iterDownloadEncryptedFile,
} from './secret-files.js';

function downloadEnd({ offset, size, maxBytes }) {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset % 4096 ||
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 0
  ) {
    throw new RangeError('Invalid download offset or byte limit');
  }
  if (
    size !== undefined &&
    (!Number.isSafeInteger(size) || size < 0 || size > maxBytes)
  ) {
    throw new RangeError('Download exceeds configured byte limit');
  }
  return size ?? maxBytes;
}

function checkedChunk(value, limit, remaining, size, boundedRange) {
  const bytes = value?.bytes;
  if (
    value?._ !== 'upload.file' ||
    !(bytes instanceof Uint8Array) ||
    bytes.length > limit
  ) {
    throw new TelegramError('Invalid download chunk');
  }
  if (!boundedRange && bytes.length > remaining) {
    throw new RangeError('Download exceeds configured byte limit');
  }
  if (size !== undefined && bytes.length < Math.min(remaining, limit)) {
    throw new TelegramError('Download ended before the advertised size', {
      type: 'TRUNCATED_FILE',
    });
  }
  return bytes.subarray(0, remaining);
}

function fileOf(media) {
  media = media.media ?? media;
  return media.document ?? media.photo ?? media;
}

function advertisedSize(file, size) {
  if (size === undefined && file._ === 'photo') {
    return photoBytes(photoVariant(file));
  }
  return size === undefined && file._ === 'document' && file.size !== undefined
    ? Number(file.size)
    : size;
}

function locationOf(media) {
  media = fileOf(media);
  if (media._?.startsWith('input') && media._.endsWith('FileLocation')) {
    return media;
  }
  const common = {
    id: media.id,
    access_hash: media.access_hash,
    file_reference: media.file_reference,
  };
  if (media._ === 'document') {
    return { _: 'inputDocumentFileLocation', ...common, thumb_size: '' };
  }
  if (media._ === 'photo') {
    const size = photoVariant(media);
    if (!size) {
      throw new TypeError('Photo has no downloadable size');
    }
    return { _: 'inputPhotoFileLocation', ...common, thumb_size: size.type };
  }
  throw new TypeError(
    'Download requires a document, photo or InputFileLocation'
  );
}

/** File operations shared by adapters with only raw MTProto support. */
export class MediaOperations {
  originRefresh(media, options) {
    if (!media.peer_id || !media.id) {
      return undefined;
    }
    return async (location) => {
      const messages = await this.getMessages(media.peer_id, {
        ...options,
        ids: [media.id],
      });
      const [fresh] = messages;
      if (
        messages.length !== 1 ||
        fresh?.id !== media.id ||
        !samePeer(fresh.peer_id, media.peer_id) ||
        !fresh.media ||
        fileOf(fresh).id !== location.id ||
        !sameAttachment(fileOf(media), fileOf(fresh))
      ) {
        throw new TelegramError(
          'The original message no longer contains this file',
          {
            type: 'FILE_REFERENCE_CHANGED',
          }
        );
      }
      return fresh;
    };
  }

  uploadFile(file, options = {}) {
    return withFileSource(file, options, (source, settings) =>
      uploadSource(this.rpc.bind(this), source, settings)
    );
  }

  uploadEncryptedFile(file, options) {
    return uploadEncryptedFile(this.rpc.bind(this), file, options);
  }

  downloadEncryptedFile(file, options) {
    return downloadEncryptedFile(this.rpc.bind(this), file, options);
  }

  iterDownloadEncryptedFile(file, options) {
    return iterDownloadEncryptedFile(this.rpc.bind(this), file, options);
  }

  async prepareMedia(options) {
    const { file, media, thumb, ...settings } = mediaSettings(options);
    settings.signal?.throwIfAborted();
    if (!media._.startsWith('inputMediaUploaded')) {
      return media;
    }
    media.file = ['inputFile', 'inputFileBig'].includes(file?._)
      ? file
      : await this.uploadFile(file, settings);
    if (thumb !== undefined && media._ === 'inputMediaUploadedDocument') {
      media.thumb = await this.prepareThumbnail(thumb, settings);
    }
    return media;
  }

  prepareThumbnail(file, options) {
    const { file: handle } = mediaSettings({ file });
    return ['inputFile', 'inputFileBig'].includes(handle?._)
      ? handle
      : this.uploadFile(file, {
          ...options,
          workers: 1,
          filename: undefined,
          onProgress: undefined,
          progressCallback: undefined,
        });
  }

  async sendFile(peer, { file, caption = '', ...options }) {
    if (Array.isArray(file)) {
      return this.sendAlbum(peer, file, { ...options, caption });
    }
    const content = await fileCaption(caption, options, (user) =>
      this.resolvePeer(user, options)
    );
    const input = await this.resolvePeer(peer, options);
    const media = await this.prepareMedia({
      file,
      ...accountTextOptions(options),
    });
    return this.rpc(
      'messages.sendMedia',
      {
        ...accountSendOptions(options, 'messages.sendMedia'),
        ...content,
        peer: input,
        media,
        random_id: options.randomId ?? randomId(),
      },
      options
    );
  }

  async reusableMedia(peer, media, options) {
    if (['inputMediaPhoto', 'inputMediaDocument'].includes(media._)) {
      return media;
    }
    const result = await this.rpc(
      'messages.uploadMedia',
      { peer, media },
      options
    );
    const value = result.photo ?? result.document;
    if (!['photo', 'document'].includes(value?._)) {
      throw new TelegramError('Telegram did not return reusable album media');
    }
    const type = value._ === 'photo' ? 'Photo' : 'Document';
    return {
      _: `inputMedia${type}`,
      ...reusableMediaFlags(media),
      id: {
        _: `input${type}`,
        id: value.id,
        access_hash: value.access_hash,
        file_reference: value.file_reference,
      },
    };
  }

  async sendAlbum(peer, files, { caption = '', ...options } = {}) {
    if (!Array.isArray(files) || files.length < 2 || files.length > 10) {
      throw new RangeError('An album requires 2 to 10 items');
    }
    const captions = await albumCaptions(files, caption, options, (user) =>
      this.resolvePeer(user, options)
    );
    for (const { settings } of captions) {
      mediaSettings(settings);
    }
    const input = await this.resolvePeer(peer, options);
    const multi_media = [];
    for (const { settings, content, randomId: itemRandomId } of captions) {
      options.signal?.throwIfAborted();
      const media = await this.reusableMedia(
        input,
        await this.prepareMedia(settings),
        options
      );
      multi_media.push({
        _: 'inputSingleMedia',
        media,
        ...content,
        random_id: itemRandomId ?? randomId(),
      });
    }
    return this.rpc(
      'messages.sendMultiMedia',
      {
        ...accountSendOptions(options, 'messages.sendMultiMedia'),
        peer: input,
        multi_media,
      },
      options
    );
  }

  async *iterDownload(
    media,
    {
      offset = 0,
      size,
      maxBytes = 512 * 1024 * 1024,
      refreshFileReference,
      onProgress,
      ...options
    } = {}
  ) {
    const file = fileOf(media);
    const boundedRange = size !== undefined;
    size = advertisedSize(file, size);
    const end = downloadEnd({ offset, size, maxBytes });
    options = { dc: file.dc_id, ...options };
    refreshFileReference ??= this.originRefresh(media, options);
    let location = locationOf(media);
    // An exact multiple of PART_SIZE has no short final chunk. Request
    // the minimum aligned part at the ceiling to distinguish EOF from overflow.
    const last = size === undefined ? end : end - 1;
    for (let position = offset; position <= last; position += PART_SIZE) {
      const limit = position === end ? 4096 : PART_SIZE;
      options.signal?.throwIfAborted();
      const result = await this.getFileChunk(
        location,
        position,
        options,
        refreshFileReference,
        limit
      );
      options.signal?.throwIfAborted();
      location = result.location;
      const chunk = checkedChunk(
        result.value,
        limit,
        end - position,
        size,
        boundedRange
      );
      if (chunk.length) {
        yield chunk;
      }
      await onProgress?.(position + chunk.length, size);
      if (chunk.length < PART_SIZE) {
        return;
      }
    }
    if (size === undefined) {
      throw new RangeError('Download exceeds configured byte limit');
    }
  }

  async getFileChunk(location, offset, options, refresh, limit) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const value = await this.rpc(
          'upload.getFile',
          {
            location,
            offset: BigInt(offset),
            limit,
            cdn_supported: false,
          },
          options
        );
        if (value._ === 'upload.fileCdnRedirect') {
          throw new UnsupportedError(
            'Unexpected CDN redirect with cdn_supported disabled'
          );
        }
        return { value, location };
      } catch (error) {
        if (
          !refresh ||
          attempt ||
          !/FILE_REFERENCE_(?:EXPIRED|\d+_EXPIRED|EMPTY)/.test(
            error.type ?? error.message
          )
        ) {
          throw error;
        }
        location = locationOf(await refresh(location));
      }
    }
  }

  async downloadMedia(media, options = {}) {
    const maxBytes = options.maxBytes ?? 64 * 1024 * 1024;
    const chunks = [];
    let length = 0;
    for await (const chunk of this.iterDownload(media, {
      ...options,
      maxBytes,
    })) {
      chunks.push(chunk);
      length += chunk.length;
    }
    return joinBytes(chunks, length);
  }
}
