import { parseStoredJson } from './json.js';
import {
  closeSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const maxBytes = 128 * 1024 * 1024;
export const chunk = 256 * 1024;
function write(path, data) {
  const fd = openSync(path, 'wx', 0o600);
  try {
    writeFileSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
export function hash(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}
function check(size) {
  if (size > maxBytes) {
    throw new RangeError('Journal section exceeds 128 MiB');
  }
}
function read(path, limit = maxBytes) {
  const info = lstatSync(path);
  if (!info.isFile() || info.size > limit) {
    throw new Error('Invalid journal file');
  }
  return readFileSync(path);
}
function parseSection(bytes) {
  const value = parseStoredJson(bytes, 'journal section');
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value;
  }
  throw new SyntaxError('Invalid journal section');
}
export function loadState(parent, data = read(join(parent, 'state'))) {
  if (data[0] !== 35) {
    return parseSection(data);
  }
  const chunks = chunkIds(data).map((id) => {
    const bytes = read(join(parent, id), chunk);
    checkChunk(id, bytes);
    return bytes;
  });
  return parseSection(Buffer.concat(chunks));
}

export function chunkIds(data) {
  const manifest = data.toString().split('\n');
  if (manifest.shift() !== '#anygram-1' || manifest.length > maxBytes / chunk) {
    throw new Error('Invalid journal manifest');
  }
  if (!manifest.length || manifest.some((id) => !/^[a-f0-9]{64}$/.test(id))) {
    throw new Error('Invalid journal chunk');
  }
  return manifest;
}

export function checkChunk(id, bytes) {
  if (bytes.length > chunk || hash(bytes) !== id) {
    throw new Error('Corrupt journal chunk');
  }
}
// Immutable chunks belong to each generation via hard links. Retiring a losing
// writer or a previous generation never deletes a current writer's data.
export function writeState(stage, parent, state) {
  const json = JSON.stringify(state);
  check(Buffer.byteLength(json));
  const path = join(stage, 'state');
  if (json.length < chunk) {
    write(path, json);
    return;
  }
  const data = Buffer.from(json);
  const names = ['#anygram-1'];
  const seen = new Set();
  for (let at = 0; at < data.length; at += chunk) {
    const bytes = data.subarray(at, at + chunk);
    const id = hash(bytes);
    names.push(id);
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const dest = join(stage, id);
    try {
      linkSync(join(parent, id), dest);
    } catch (error) {
      if (!['ENOENT', 'EPERM', 'ENOTSUP', 'EMLINK'].includes(error.code)) {
        throw error;
      }
      write(dest, bytes);
    }
  }
  write(path, names.join('\n'));
}
