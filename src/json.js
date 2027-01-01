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

export function parseUniqueJson(input) {
  const text = typeof input === 'string' ? input : utf8.decode(input);
  const value = JSON.parse(text);
  if (wireMembers(text) !== decodedMembers(value)) {
    throw new TypeError('Duplicate JSON field');
  }
  return value;
}

// Parser messages can include private text from persisted sessions or updates.
export function parseStoredJson(input, section) {
  try {
    return parseUniqueJson(input);
  } catch {
    throw new SyntaxError(`Invalid ${section}`);
  }
}
