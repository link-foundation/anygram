import {
  validRecordSize,
  validRecordShape,
  validRecordDepth,
} from './portable.js';
import { Parser } from 'links-notation';
import { encodeCompact } from 'lino-objects-codec';
import { InputFile } from './input-file.js';
import { pack, unpack } from './journal.js';

const invalid = () => {
  throw new TypeError('Invalid Anygram record');
};

const integer = /^(?:0|-?[1-9]\d{0,127})$/;

function scalar(value) {
  if (typeof value === 'bigint' && !integer.test(String(value))) {
    invalid();
  }
  if (
    typeof value === 'number' &&
    (!Number.isFinite(value) ||
      Object.is(value, -0) ||
      (Number.isInteger(value) && !Number.isSafeInteger(value)))
  ) {
    invalid();
  }
  if (typeof value === 'string' && /\p{Surrogate}/u.test(value)) {
    invalid();
  }
  return pack(value);
}

function entries(input, output, visit) {
  for (const [key, value] of Object.entries(input)) {
    if (key === '__proto__' || /\p{Surrogate}/u.test(key)) {
      invalid();
    }
    output[key] = visit(value);
  }
  return output;
}

// Memoize before descending. Journal snapshots keep their existing tree
// encoding and never acquire the record-only definition or reference tags.
function snapshot(value, shared, memo = new Map(), depth = 0) {
  if (!validRecordDepth(depth)) {
    invalid();
  }
  if (!value || typeof value !== 'object') {
    return scalar(value);
  }
  if (memo.has(value)) {
    shared.add(memo.get(value));
    return memo.get(value);
  }
  if (value instanceof Uint8Array) {
    const encoded = pack(value);
    memo.set(value, encoded);
    return encoded;
  }
  const visit = (v) => snapshot(v, shared, memo, depth + 1);
  if (value instanceof InputFile) {
    if (
      !(value.fileData instanceof Uint8Array) ||
      ![value.filename, value.mimeType].every(
        (v) => v === undefined || typeof v === 'string'
      )
    ) {
      invalid();
    }
    const file = [
      'file',
      visit(value.fileData),
      visit(value.filename),
      visit(value.mimeType),
    ];
    memo.set(value, file);
    return file;
  }
  if (Array.isArray(value)) {
    const list = ['list', []];
    memo.set(value, list);
    list[1] = Array.from(value, visit);
    return list;
  }
  const output = {};
  memo.set(value, output);
  return entries(value, output, visit);
}

function jsonGraph(value, shared, names = new Map()) {
  if (value === undefined) {
    return ['undefined'];
  }
  if (names.has(value)) {
    return ['ref', names.get(value)];
  }
  const define = shared.has(value);
  const id = `obj_${names.size}`;
  if (define) {
    names.set(value, id);
  }
  const visit = (v) => jsonGraph(v, shared, names);
  const result = Array.isArray(value)
    ? value.map(visit)
    : value && typeof value === 'object'
      ? entries(value, {}, visit)
      : value;
  return define ? ['define', id, result] : result;
}

function checkWire(text, format) {
  if (typeof text !== 'string' || !['json', 'lino'].includes(format)) {
    invalid();
  }
  if (!validRecordSize(Buffer.byteLength(text))) {
    invalid();
  }
  if (format === 'lino' && /[^a-zA-Z0-9_+/:=() .{}~-]/.test(text)) {
    invalid();
  }
  checkDepth(text);
}

function checkDepth(text) {
  let nodes = 0;
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted && c === '\\') {
      i++;
    } else if (c === '"') {
      quoted = !quoted;
    } else if (!quoted && '([{'.includes(c)) {
      if (!validRecordShape(++depth, ++nodes)) {
        invalid();
      }
    } else if (!quoted && ')]}'.includes(c) && --depth < 0) {
      invalid();
    }
  }
  if (depth || quoted) {
    invalid();
  }
}

export function encodeRecord(value, format = 'lino') {
  if (format !== 'lino' && format !== 'json') {
    invalid();
  }
  const shared = new Set();
  const obj = snapshot(value, shared);
  const text =
    format === 'lino'
      ? encodeCompact({ obj })
      : JSON.stringify(jsonGraph(obj, shared));
  checkWire(text, format);
  return text;
}

function restore(value, memo = new Map(), id) {
  if (!value || typeof value !== 'object') {
    return value;
  }
  const save = (output) => {
    if (id !== undefined) {
      memo.set(id, output);
    }
    return output;
  };
  const visit = (v) => restore(v, memo);
  if (!Array.isArray(value)) {
    return entries(value, save({}), visit);
  }
  return restoreTag(value, memo, save, visit);
}

function restoreTag(value, memo, save, visit) {
  const [tag, data, body] = value;
  switch (tag) {
    case 'define':
      if (typeof data !== 'string' || memo.has(data)) {
        invalid();
      }
      return restore(body, memo, data);
    case 'ref':
      if (!memo.has(data)) {
        invalid();
      }
      return memo.get(data);
    case 'undefined':
      return undefined;
    case 'list': {
      const output = save([]);
      for (const item of data) {
        output.push(visit(item));
      }
      return output;
    }
    case 'file':
      return save(
        Object.assign(new InputFile(visit(data), visit(body)), {
          mimeType: visit(value[3]),
        })
      );
    case 'integer':
    case 'bytes':
      if (
        typeof data !== 'string' ||
        (tag === 'integer' && !integer.test(data))
      ) {
        invalid();
      }
      return save(unpack(value));
    default:
      return invalid();
  }
}

// Treat the first bare ID in an array as a reference. The upstream
// decoder can mistake it for a legacy definition (codec issue 128).
function readLink({ id, values }) {
  if (!values.length) {
    return ['ref', id];
  }
  const [marker, payload] = values;
  const children = values.slice(1);
  let result;
  switch (marker.id) {
    case 'array':
      result = children.map(readLink);
      break;
    case 'object':
      result = Object.fromEntries(
        children.map(({ values: [key, v] }) => {
          const name = readLink(key);
          if (typeof name !== 'string') {
            invalid();
          }
          return [name, readLink(v)];
        })
      );
      break;
    case 'null':
      return null;
    case 'undefined':
      return undefined;
    case 'bool':
      return payload.id === 'true';
    case 'int':
    case 'float':
      return Number(payload.id);
    case 'str':
      return Buffer.from(payload.id, 'base64').toString();
    default:
      return invalid();
  }
  return id ? ['define', id, result] : result;
}

// Re-encoding rejects ambiguous or lossy input, including duplicate keys,
// malformed scalar tags, unreferenced definitions and trailing records.
export function decodeRecord(text, format = 'lino') {
  try {
    checkWire(text, format);
    const packed =
      format === 'json'
        ? JSON.parse(text)
        : readLink(new Parser().parse(text)[0]);
    const result = restore(packed);
    if (encodeRecord(result, format) === text) {
      return result;
    }
  } catch {
    // Parser diagnostics can contain private record contents.
  }
  return invalid();
}
