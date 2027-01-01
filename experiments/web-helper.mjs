#!/usr/bin/env node
// Inert conformance helper. Never opens a browser or contacts Telegram.
import { serveWeb } from '../src/web.js';
import assert from 'node:assert/strict';
await serveWeb(
  (r) => {
    assert.equal(process.env.ANYGRAM_TEST_SECRET, undefined);
    assert.equal(r.account, '1');
    assert.equal(r.peer, '-100');

    if (r.operation === 'draft') {
      assert.equal(r.write, true);
      assert.equal(r.text, '🙂');
      return {
        key: r.key,
        state: 'verified',
        peer: r.key === 'wrong' ? '-101' : r.peer,
        draftDate: {
          absent: undefined,
          type: true,
          zero: 0,
          overflow: 2147483648,
          ok: 12,
          scoped: 12,
        }[r.key],
        ...(r.key === 'scoped' && { message: '7' }),
      };
    }
    if (r.operation === 'schedule') {
      return scheduled(r);
    }
    if (r.operation === 'thread') {
      assert.equal(r.message, '7');
      assert.equal(r.topic, '5');
      assert.equal(r.write ?? false, false);
      return {
        key: r.key,
        state: 'verified',
        message: r.key === 'wrong' ? '8' : '7',
        topic: r.key === 'absent' ? undefined : r.key === 'other' ? '4' : '5',
      };
    }
    if (r.operation === 'search') {
      assert.equal(r.message, undefined);
      assert.equal(r.text, '🙂');
      assert.equal(r.write ?? false, false);
      return {
        key: r.key,
        state: 'verified',
        message: r.key === 'wrong' ? '0' : '7',
      };
    }
    if (['dialogs', 'archive', 'unarchive'].includes(r.operation)) {
      return dialog(r);
    }
    return mutation(r);
  },
  new globalThis.AbortController().signal,
  process.stdin,
  {
    write(line) {
      const {
        result: { key },
      } = JSON.parse(line);
      if (key === 'duplicate') {
        line = line.replace('"state":', '"st\\u0061te":"uncertain","state":');
      }
      process.stdout.write(line);
    },
  }
);

function mutation(r) {
  assert.equal(r.message, '7');
  assert.equal(r.write, true);
  assert.ok(['a', 'k'].includes(r.client));
  if (['pin', 'unpin'].includes(r.operation)) {
    assert.equal(r.text, undefined);
    const pinned = r.operation === 'pin';
    return {
      key: r.key,
      state: 'verified',
      message: r.key === 'wrong' ? '8' : '7',
      ...(r.key !== 'absent' && {
        pinned: r.key === 'inverse' ? !pinned : pinned,
      }),
    };
  }
  if (['reaction', 'unreact'].includes(r.operation)) {
    assert.equal(r.text, '🙂');
    const chosen = r.operation === 'reaction';
    return {
      key: r.key,
      state: 'verified',
      message: r.key === 'wrong' ? '8' : '7',
      reaction: r.key === 'other' ? '👍' : r.text,
      ...(r.key !== 'absent' && {
        chosen: r.key === 'inverse' ? !chosen : chosen,
      }),
    };
  }
  assert.ok(['edit', 'reply'].includes(r.operation));
  assert.equal(r.text, '🙂');
  if (r.operation === 'reply') {
    return {
      key: r.key,
      message: r.key === 'same-id' ? '7' : '8',
      replyTo: r.key === 'wrong-parent' ? '6' : '7',
      state: 'verified',
    };
  }
  return edit(r);
}

function edit(r) {
  const scope = {
    account: r.account,
    client: r.client,
    peer: r.peer,
    topic: r.topic,
    operation: r.operation,
  };
  const other = {
    account: '2',
    client: r.client === 'a' ? 'k' : 'a',
    peer: '-101',
    topic: '8',
    operation: 'send',
  };
  if (Object.hasOwn(other, r.key)) {
    scope[r.key] = other[r.key];
  }
  return {
    ...scope,
    key: r.key,
    message: r.key === 'wrong' ? '8' : '7',
    state: r.key === 'pending' ? 'uncertain' : 'verified',
  };
}

function dialog(r) {
  assert.equal(r.write ?? false, r.operation !== 'dialogs');
  const archived = r.operation === 'archive';
  return {
    key: r.key,
    state: 'verified',
    peer: r.key === 'wrong' ? '-101' : r.peer,
    ...(r.key !== 'absent' && {
      archived: r.key === 'inverse' ? !archived : archived,
    }),
    ...(r.key === 'type' && { archived: 0 }),
    ...(r.key === 'scoped' && { topic: '7' }),
  };
}

function scheduled(r) {
  assert.equal(r.message, '7');
  assert.equal(r.write ?? false, false);
  return {
    key: r.key,
    state: 'verified',
    message: r.key === 'wrong' ? '8' : '7',
    scheduledAt:
      r.key === 'absent'
        ? undefined
        : r.key === 'other'
          ? 2147483648
          : 2147483646,
  };
}
