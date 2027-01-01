import { Session } from './session.js';
import { FileSessionStore, loadSessionFile } from './storage.js';

export const maxBytes = 8192;

export function authorized(value) {
  try {
    const session = new Session(value.trim());
    if (!session.options().authKey) {
      throw new TypeError();
    }
    const saved = session.save();
    if (Buffer.byteLength(saved) > maxBytes) {
      throw new TypeError();
    }
    return saved;
  } catch {
    throw new TypeError('Invalid account session');
  }
}

export class PrivateSessionStore extends FileSessionStore {
  constructor(path) {
    super(path, { maxBytes });
  }
  load({ signal } = {}) {
    return loadSessionFile(
      this.path,
      { maxBytes, signal, privateFile: true },
      authorized
    );
  }
}
