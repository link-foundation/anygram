const attributes = {
  name: [['documentAttributeFilename'], 'fileName'],
  width: [['documentAttributeImageSize', 'documentAttributeVideo'], 'w'],
  height: [['documentAttributeImageSize', 'documentAttributeVideo'], 'h'],
  duration: [['documentAttributeAudio', 'documentAttributeVideo'], 'duration'],
  title: [['documentAttributeAudio'], 'title'],
  performer: [['documentAttributeAudio'], 'performer'],
  emoji: [['documentAttributeSticker'], 'alt'],
  stickerSet: [['documentAttributeSticker'], 'stickerset'],
};

/** Derived metadata over detached message media, without a vendor runtime. */
export class AccountFile {
  constructor(media) {
    this.media = media;
  }
  get id() {
    throw new Error('Unsupported');
  }
  get mimeType() {
    return this.media._ === 'photo' ? 'image/jpeg' : this.media.mimeType;
  }
  get size() {
    if (this.media._ === 'document') {
      return this.media.size;
    }
    return photoBytes(this.media.sizes?.at(-1));
  }
}

for (const [name, [types, field]] of Object.entries(attributes)) {
  Object.defineProperty(AccountFile.prototype, name, {
    get() {
      return this.media.attributes?.find((entry) => types.includes(entry._))?.[
        field
      ];
    },
  });
}

// A stripped preview, placeholder or path cannot be fetched as a photo.
export function photoVariant(file) {
  return file.sizes?.findLast(
    (entry) =>
      typeof entry.type === 'string' &&
      !['photoSizeEmpty', 'photoStrippedSize', 'photoPathSize'].includes(
        entry._
      )
  );
}

export function photoBytes(size) {
  switch (size?._) {
    case 'photoSize':
      return size.size;
    case 'photoSizeEmpty':
      return 0;
    case 'photoCachedSize':
      return size.bytes.length;
    case 'photoStrippedSize':
      return (
        size.bytes.length +
        (size.bytes.length >= 3 && size.bytes[0] === 1 ? 622 : 0)
      );
    case 'photoSizeProgressive':
      return size.sizes.at(-1);
    default:
      return undefined;
  }
}

export function sameAttachment(file, fresh) {
  if (file._ !== fresh._ || file.id !== fresh.id || file.size !== fresh.size) {
    return false;
  }
  if (file._ !== 'photo') {
    return true;
  }
  const before = photoVariant(file);
  const after = photoVariant(fresh);
  return (
    before?.type === after?.type && photoBytes(before) === photoBytes(after)
  );
}
