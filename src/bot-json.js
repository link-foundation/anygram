const utf8 = new globalThis.TextDecoder('utf-8', { fatal: true });

// JSON.parse silently collapses repeated keys, including equivalent escapes.
// In valid JSON every colon outside a string represents exactly one member.
// Compare totals without recursing on potentially deep webhook input.
function wireMembers(text) {
  let quoted = false;
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') {
      i++;
    } else if (text[i] === '"') {
      quoted = !quoted;
    } else if (!quoted && text[i] === ':') {
      count++;
    }
  }
  return count;
}

function decodedMembers(value) {
  const pending = [value];
  let count = 0;
  while (pending.length) {
    const item = pending.pop();
    if (!item || typeof item !== 'object') {
      continue;
    }
    const array = Array.isArray(item);
    const values = array ? item : Object.values(item);
    if (!array) {
      count += values.length;
    }
    for (const child of values) {
      if (child && typeof child === 'object') {
        pending.push(child);
      }
    }
  }
  return count;
}

// Validate syntax first, including object keys and escapes. Older Node
// versions do not supply source text to JSON.parse revivers. Only revisit
// payloads which might contain an unsafe integer or an overflowing exponent.
export function parseBotJson(input) {
  const text = typeof input === 'string' ? input : utf8.decode(input);
  const value = JSON.parse(text);
  if (wireMembers(text) !== decodedMembers(value)) {
    throw new TypeError('Duplicate Bot API field');
  }
  if (!/\d{16}|[eE]\+?\d{3}/.test(text)) {
    return value;
  }
  let quoted = false;
  let offset = 0;
  const parts = [];
  for (const match of text.matchAll(
    /\\.|"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g
  )) {
    const raw = match[0];
    if (raw === '"') {
      quoted = !quoted;
    } else if (!quoted) {
      const number = Number(raw);
      if (!/[.eE]/.test(raw) && !Number.isSafeInteger(number)) {
        parts.push(text.slice(offset, match.index), '"', raw, '"');
        offset = match.index + raw.length;
      } else if (!Number.isFinite(number)) {
        throw new RangeError('Invalid Bot API number');
      }
    }
  }
  if (!offset) {
    return value;
  }
  parts.push(text.slice(offset));
  return JSON.parse(parts.join(''));
}

// A framework may already have rounded an integer. Refuse the update when
// the original digits are no longer available.
export function checkBotNumber(key, value) {
  if (
    typeof value === 'number' &&
    (!Number.isFinite(value) ||
      (Number.isInteger(value) && !Number.isSafeInteger(value)))
  ) {
    throw new RangeError('Unsafe Bot API number');
  }
  return value;
}
