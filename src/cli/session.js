import { rm } from 'node:fs/promises';
import { Session } from '../session.js';
import { FileSessionStore, readTextFile } from '../storage.js';
import { abortable } from '../cancellation.js';
import { requireOption } from './options.js';
import { publishPrivate } from './download.js';

const maxBytes = 8192;

async function withReader(stream, signal, read) {
  signal.throwIfAborted();
  requireOption(
    !stream?.isTTY && typeof stream?.[Symbol.asyncIterator] === 'function'
  );
  const reader = stream[Symbol.asyncIterator]();
  try {
    return await read(reader);
  } finally {
    // A pending next() may keep a generator's return() waiting indefinitely.
    await abortable(reader.return?.(), signal);
  }
}

export function input(stream, max, signal) {
  return withReader(stream, signal, async (reader) => {
    const parts = [];
    let size = 0;
    for (;;) {
      const { done, value } = await abortable(reader.next(), signal);
      if (done) {
        break;
      }
      size += Buffer.byteLength(value);
      requireOption(size <= max);
      parts.push(Buffer.from(value));
    }
    requireOption(size > 0);
    return new globalThis.TextDecoder('utf-8', { fatal: true }).decode(
      Buffer.concat(parts)
    );
  });
}

function authorized(value) {
  try {
    const session = new Session(value.trim());
    requireOption(session.options().authKey);
    const saved = session.save();
    requireOption(Buffer.byteLength(saved) <= maxBytes);
    return saved;
  } catch {
    throw new TypeError('Invalid account session');
  }
}

export class CliSessionStore extends FileSessionStore {
  constructor(path) {
    super(path, { maxBytes });
  }
  async load({ signal } = {}) {
    try {
      return authorized(
        await readTextFile(this.path, { maxBytes, signal, privateFile: true })
      );
    } catch (error) {
      signal?.throwIfAborted();
      if (error.code === 'ENOENT') {
        return '';
      }
      throw error;
    }
  }
}

export async function sessionCommand(o, store, stdin, signal) {
  signal.throwIfAborted();
  if (o.command === 'auth logout') {
    await rm(store.path);
    return { localSession: false };
  }
  const importing = o.command === 'auth import';
  const value = importing
    ? authorized(await input(stdin, maxBytes, signal))
    : await store.load({ signal });
  requireOption(value);
  await publishPrivate(
    importing ? store.path : o.output,
    signal,
    async (handle) => {
      await handle.writeFile(value, { signal });
      return Buffer.byteLength(value);
    }
  );
  return { saved: true };
}

export function withLogin(stdin, signal, connect) {
  return withReader(stdin, signal, (reader) => connect(login(reader, signal)));
}

function login(reader, signal) {
  let buffered = Buffer.alloc(0);
  let size = 0;
  const field = async (key) => {
    signal.throwIfAborted();
    while (!buffered.includes('\n')) {
      const { done, value } = await abortable(reader.next(), signal);
      requireOption(!done);
      size += Buffer.byteLength(value);
      requireOption(size <= 4096);
      buffered = Buffer.concat([buffered, Buffer.from(value)]);
    }
    const end = buffered.indexOf('\n');
    let entry;
    try {
      entry = JSON.parse(
        new globalThis.TextDecoder('utf-8', { fatal: true }).decode(
          buffered.subarray(0, end)
        )
      );
    } catch {
      throw new TypeError('Invalid login input');
    }
    buffered = buffered.subarray(end + 1);
    requireOption(typeof entry?.[key] === 'string' && entry[key].length > 0);
    return entry[key];
  };
  return {
    phoneNumber: () => field('phoneNumber'),
    phoneCode: () => field('phoneCode'),
    password: () => field('password'),
  };
}
