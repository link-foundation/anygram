import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { runHelper } from '../src/cli/web.js';
const path = fileURLToPath(
  new globalThis.URL('./web-helper.mjs', import.meta.url)
);
const signal = new globalThis.AbortController().signal;
for (const client of ['a', 'k']) {
  const search = {
    client,
    key: 'find',
    account: '1',
    peer: '-100',
    operation: 'search',
    text: '🙂',
  };
  assert.deepEqual(await runHelper(path, search, signal), {
    key: 'find',
    state: 'verified',
    message: '7',
  });
  await assert.rejects(runHelper(path, { ...search, key: 'wrong' }, signal));
  const draft = { ...search, key: 'ok', operation: 'draft', write: true };
  assert.deepEqual(await runHelper(path, draft, signal), {
    key: 'ok',
    state: 'verified',
    peer: '-100',
    draftDate: 12,
  });
  for (const key of ['wrong', 'absent', 'type', 'zero', 'overflow', 'scoped']) {
    await assert.rejects(runHelper(path, { ...draft, key }, signal));
  }
  const schedule = {
    ...search,
    operation: 'schedule',
    message: '7',
    text: undefined,
  };
  assert.deepEqual(await runHelper(path, schedule, signal), {
    key: 'find',
    state: 'verified',
    message: '7',
    scheduledAt: 2147483646,
  });
  const thread = {
    ...search,
    operation: 'thread',
    message: '7',
    topic: '5',
    text: undefined,
  };
  assert.deepEqual(await runHelper(path, thread, signal), {
    key: 'find',
    state: 'verified',
    message: '7',
    topic: '5',
  });
  for (const key of ['absent', 'wrong', 'other']) {
    await assert.rejects(runHelper(path, { ...schedule, key }, signal));
    await assert.rejects(runHelper(path, { ...thread, key }, signal));
  }
  const run = (key, operation = 'edit') =>
    runHelper(
      path,
      {
        key,
        client,
        account: '1',
        peer: '-100',
        ...(!['dialogs', 'archive', 'unarchive'].includes(operation) && {
          message: '7',
        }),
        ...(['edit', 'reply', 'reaction', 'unreact'].includes(operation) && {
          text: '🙂',
        }),
        operation,
        write: operation !== 'dialogs',
      },
      signal
    );
  assert.deepEqual(await run('ok'), {
    key: 'ok',
    state: 'verified',
    message: '7',
  });
  assert.deepEqual(await run('pending'), {
    key: 'pending',
    state: 'uncertain',
  });
  for (const key of [
    'wrong',
    'duplicate',
    'account',
    'client',
    'peer',
    'topic',
    'operation',
  ]) {
    await assert.rejects(run(key), /Unknown browser result/);
  }
  assert.deepEqual(await run('reply', 'reply'), {
    key: 'reply',
    state: 'verified',
    message: '8',
    replyTo: '7',
  });
  for (const operation of ['reaction', 'unreact']) {
    assert.deepEqual(await run('ok', operation), {
      key: 'ok',
      state: 'verified',
      message: '7',
      reaction: '🙂',
      chosen: operation === 'reaction',
    });
    for (const key of ['inverse', 'absent', 'wrong', 'other']) {
      await assert.rejects(run(key, operation));
    }
  }
  for (const operation of ['dialogs', 'archive', 'unarchive']) {
    assert.deepEqual(await run('ok', operation), {
      state: 'verified',
      key: 'ok',
      peer: '-100',
      archived: operation === 'archive',
    });
    for (const key of [
      'absent',
      operation === 'dialogs' ? 'type' : 'inverse',
      'wrong',
      'scoped',
    ]) {
      await assert.rejects(run(key, operation));
    }
  }
  for (const operation of ['pin', 'unpin']) {
    assert.deepEqual(await run('ok', operation), {
      key: 'ok',
      state: 'verified',
      message: '7',
      pinned: operation === 'pin',
    });
    for (const key of ['absent', 'inverse', 'wrong']) {
      await assert.rejects(run(key, operation));
    }
  }
  for (const key of ['wrong-parent', 'same-id']) {
    await assert.rejects(run(key, 'reply'));
  }
}

if (process.env.ANYGRAM_TEST_BROWSER) {
  for (const client of ['a', 'k']) {
    const request = {
      key: 'matrix',
      client,
      account: '11',
      peer: '-1000000000123',
      message: '42',
      operation: 'edit',
      write: true,
      text: '🙂',
    };
    assert.deepEqual(
      await runHelper(process.env.ANYGRAM_TEST_BROWSER, request, signal),
      { key: 'matrix', state: 'verified', message: '42' }
    );
  }
}
