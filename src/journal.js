import { loadState, writeState } from './journal-files.js';
import { WorkerJournal } from './worker-journal.js';
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { InputFile } from './input-file.js';

export const digest = (value) =>
  createHash('sha256').update(String(value)).digest('hex');

// Encode arrays too, so an inbound object can never impersonate a type tag.
export function pack(value) {
  if (typeof value === 'bigint') {
    return ['integer', String(value)];
  }
  if (value instanceof Uint8Array) {
    return ['bytes', Buffer.from(value).toString('base64')];
  }
  if (value instanceof InputFile) {
    if (!(value.fileData instanceof Uint8Array)) {
      throw new TypeError('Snapshot upload bytes before scheduling');
    }
    return ['file', pack(value.fileData), value.filename, value.mimeType];
  }
  if (Array.isArray(value)) {
    return ['list', value.map(pack)];
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, pack(v)])
    );
  }
  if (typeof value === 'function' || typeof value === 'symbol') {
    throw new TypeError('Non-serializable journal value');
  }
  return value;
}
export function unpack(value) {
  if (Array.isArray(value)) {
    const [kind, v, name] = value;
    switch (kind) {
      case 'integer':
        return BigInt(v);
      case 'bytes':
        return Buffer.from(v, 'base64');
      case 'file':
        return Object.assign(new InputFile(unpack(v), name), {
          mimeType: value[3],
        });
      case 'list':
        return v.map(unpack);
      default:
        throw new Error('Unknown journal type');
    }
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, unpack(v)])
    );
  }
  return value;
}

function secure(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const info = lstatSync(directory);
  if (
    !info.isDirectory() ||
    (process.platform !== 'win32' &&
      (info.mode & 0o077 || (process.getuid && info.uid !== process.getuid())))
  ) {
    throw new Error('Journal requires a private, owner-only directory');
  }
}
function sync(path) {
  if (process.platform === 'win32') {
    return;
  }
  const fd = openSync(path, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
function generations(root) {
  return readdirSync(root)
    .filter((name) => /^\d+$/.test(name))
    .map(Number)
    .sort((a, b) => a - b);
}

// Each contender stages *inside* the version it read. Rename cannot replace
// a nonempty directory. Retire generations oldest first, so even a suspended
// writer loses its source path before the destination can ever be reused.
function publish(root, versions, change, draft) {
  const revision = versions.at(-1) ?? 0;
  const parent = join(root, String(revision));
  if (!revision) {
    mkdirSync(parent, { recursive: true, mode: 0o700 });
  }
  const stage = join(parent, randomUUID());
  const destination = join(root, String(revision + 1));
  try {
    mkdirSync(stage, { mode: 0o700 });
    if (!revision && generations(root).at(-1) !== 0) {
      return;
    }
    const state = draft ?? (revision ? loadState(parent) : {});
    const result = change(state);
    if (result?.then) {
      throw new TypeError('Journal transactions must be synchronous');
    }
    writeState(stage, parent, state);
    sync(stage);
    renameSync(stage, destination);
    sync(root);
    return { result };
  } catch (error) {
    if (
      !['ENOENT', 'EEXIST', 'ENOTEMPTY', 'EACCES', 'EPERM'].includes(
        error.code
      ) ||
      generations(root).at(-1) <= revision
    ) {
      throw error;
    }
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
function clean(root, versions) {
  for (const revision of versions) {
    const old = join(root, String(revision));
    const garbage = join(root, randomUUID());
    try {
      renameSync(old, garbage);
      rmSync(garbage, { recursive: true, force: true });
    } catch (error) {
      if (error.code !== 'ENOENT') {
        break;
      }
    }
  }
}

export function transactFile({ key, directory, revision, state }) {
  secure(directory);
  const root = join(directory, digest(key));
  secure(root);
  const versions = generations(root);
  const latest = versions.at(-1) ?? 0;
  if (revision === undefined) {
    try {
      return {
        revision: latest,
        state: latest ? loadState(join(root, String(latest))) : {},
      };
    } catch (error) {
      if (error.code === 'ENOENT' && generations(root).at(-1) > latest) {
        return;
      }
      throw error;
    }
  }
  if (revision !== latest) {
    return false;
  }
  const committed = publish(root, versions, () => true, state);
  if (committed) {
    clean(root, versions.length ? versions : [0]);
  }
  return !!committed;
}

/** Local transaction store. A shared implementation must serialize per key. */
export class FileJournal {
  constructor(directory = join(homedir(), '.anygram')) {
    this.directory = resolve(directory);
    secure(this.directory);
  }
  transaction(key, change) {
    const root = join(this.directory, digest(key));
    secure(root);
    for (let i = 0; i < 64; i++) {
      const versions = generations(root);
      const committed = publish(root, versions, change);
      if (committed) {
        clean(root, versions.length ? versions : [0]);
        return committed.result;
      }
    }
    throw new Error('Journal transaction contention limit exceeded');
  }
}

const scopes = new WeakMap();
function identity(options, object) {
  const credential =
    options.durability?.account ??
    options.token ??
    options.authKey ??
    options.session?.options?.().authKey ??
    (typeof options.session === 'string'
      ? options.session
      : options.session?.authKey);
  if (credential) {
    return [
      digest(
        typeof credential === 'string'
          ? credential
          : JSON.stringify(pack(credential))
      ),
      true,
    ];
  }
  // An opaque SDK may expose no credential. Never mix two unknown accounts.
  if (!scopes.has(object)) {
    scopes.set(object, randomUUID());
  }
  return [scopes.get(object), false];
}

export function journal(options, object) {
  if (options.durability === false) {
    return;
  }
  const config = options.durability ?? {};
  if (typeof config !== 'object' || Array.isArray(config)) {
    throw new TypeError('Invalid durability options');
  }
  for (const key of [
    'leaseMs',
    'maxAttempts',
    'maxQueue',
    'intervalMs',
    'maxUploadBytes',
    'retentionMs',
    'gapMs',
    'recheckMs',
  ]) {
    const value = config[key];
    if (
      value !== undefined &&
      (!Number.isSafeInteger(value) || value < (key === 'retentionMs' ? 0 : 1))
    ) {
      throw new RangeError(`Invalid durability setting ${key}`);
    }
  }
  const [key, stable] = identity(options, object);
  const store = config.store ?? new WorkerJournal(config.directory);
  if (typeof store.transaction !== 'function') {
    throw new TypeError('Expected transactional journal store');
  }
  const now = config.now ?? Date.now;
  const transaction = (section, change, namespace = key) =>
    store.transaction(`${namespace}/${section}`, (state) => {
      if (state.version === undefined && Object.keys(state).length) {
        throw new Error('Unversioned journal data');
      }
      if (state.version === undefined || state.version === 1) {
        state.version = 2;
        state.created ??= now();
      }
      if (state.version !== 2) {
        throw new Error('Unsupported journal schema');
      }
      return change(state, now());
    });
  const sender = senderId(options, config);
  return { key, stable, config, transaction, now, sender };
}

function senderId(options, config) {
  const sender =
    config.senderId ??
    options.botInfo?.id ??
    /^(\d+):/.exec(options.token)?.[1];
  return sender;
}
