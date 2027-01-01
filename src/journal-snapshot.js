// Offline only. Copy committed generations into independent private files.
// The digest binds each key and revision to its state and ordered chunk list.
import { createHash } from 'node:crypto';
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  realpath,
  rename,
  rm,
} from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { checkChunk, chunk, chunkIds, hash } from './journal-files.js';
import { verifySection } from './worker-journal.js';
import { readBytesFile } from './storage.js';

const id = /^[a-f0-9]{64}$/u;
async function directory(path) {
  const meta = await lstat(path);
  if (
    !meta.isDirectory() ||
    (process.platform !== 'win32' &&
      (meta.uid !== process.getuid() || meta.mode & 0o077))
  ) {
    throw new TypeError('Expected a private journal directory');
  }
}

async function generations(root, signal) {
  await directory(root);
  const sections = [];
  for (const key of (await readdir(root)).sort()) {
    signal?.throwIfAborted();
    if (!id.test(key)) {
      continue;
    }
    const section = join(root, key);
    await directory(section);
    let latest = 0;
    for (const name of await readdir(section)) {
      if (!/^\d+$/u.test(name)) {
        continue;
      }
      const n = Number(name);
      if (!Number.isSafeInteger(n) || String(n) !== name) {
        throw new Error('Invalid journal generation');
      }
      latest = Math.max(n, latest);
    }
    if (latest) {
      await directory(join(section, String(latest)));
      sections.push([key, String(latest)]);
    }
  }
  if (!sections.length) {
    throw new Error('No committed journal sections');
  }
  return sections;
}

async function flush(path) {
  if (process.platform === 'win32') {
    return;
  }
  const handle = await open(path, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function save(path, data, signal) {
  const handle = await open(path, 'wx', 0o600);
  try {
    await handle.writeFile(data, { signal });
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function sectionFiles(source, dest, signal) {
  const options = { privateFile: true, signal };
  const state = await readBytesFile(join(source, 'state'), {
    ...options,
    maxBytes: 16 * 1024 * 1024,
  });
  if (state[0] === 35) {
    for (const name of new Set(chunkIds(state))) {
      const bytes = await readBytesFile(join(source, name), {
        ...options,
        maxBytes: chunk,
      });
      checkChunk(name, bytes);
      if (dest) {
        await save(join(dest, name), bytes, signal);
      }
    }
  }
  // A copy is scanned again from its private staging directory before
  // publication. Validate its exact bytes there, or in place for verify.
  if (!dest) {
    try {
      await verifySection(source, state, signal);
    } catch {
      signal?.throwIfAborted();
      throw new Error('Invalid journal section');
    }
  }
  if (dest) {
    await save(join(dest, 'state'), state, signal);
    await flush(dest);
    await flush(dirname(dest));
  }
  return hash(state);
}

async function scan(source, stage, signal) {
  const sections = await generations(source, signal);
  const digest = createHash('sha256').update('anygram-journal 1\n');
  for (const [key, revision] of sections) {
    signal?.throwIfAborted();
    const dest = stage && join(stage, key, revision);
    if (dest) {
      await mkdir(dest, { recursive: true, mode: 0o700 });
    }
    const checksum = await sectionFiles(
      join(source, key, revision),
      dest,
      signal
    );
    digest.update(`section ${key} ${revision} ${checksum}\n`);
  }
  if (
    JSON.stringify(sections) !==
    JSON.stringify(await generations(source, signal))
  ) {
    throw new Error('Journal changed during snapshot');
  }
  return {
    version: 1,
    sections: sections.length,
    checksum: digest.digest('hex'),
  };
}

async function requireUnused(path) {
  try {
    await lstat(path);
  } catch (error) {
    if (error.code === 'ENOENT') {
      return;
    }
    throw error;
  }
  throw new Error('Destination already exists');
}

function compare(result, checksum) {
  if (checksum !== undefined && result.checksum !== checksum) {
    throw new Error('Journal checksum mismatch');
  }
  return result;
}

/** Copy an offline journal, or verify it against a separately retained checksum. */
export async function snapshotJournal(
  source,
  { output, checksum, signal } = {}
) {
  signal?.throwIfAborted();
  if (
    (!output && !checksum) ||
    (checksum !== undefined &&
      (typeof checksum !== 'string' || !id.test(checksum)))
  ) {
    throw new TypeError('Expected a destination or journal checksum');
  }
  if (output === undefined) {
    return compare(await scan(source, undefined, signal), checksum);
  }
  const destination = resolve(output);
  const parent = dirname(destination);
  await directory(parent);
  const root = await realpath(source);
  const actual = await realpath(parent);
  if (actual === root || actual.startsWith(root + sep)) {
    throw new Error('Destination inside journal');
  }
  await requireUnused(destination);
  const stage = await mkdtemp(join(parent, '.anygram-'));
  try {
    const result = compare(await scan(source, stage, signal), checksum);
    compare(await scan(stage, undefined, signal), result.checksum);
    await flush(stage);
    await requireUnused(destination);
    signal?.throwIfAborted();
    await rename(stage, destination);
    await flush(parent);
    return result;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
