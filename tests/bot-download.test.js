import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createClient } from '../src/index.js';
import { download } from '../src/cli/download.js';
import { isolatedJournal } from './fixtures/durability.js';

const fixture = async () =>
  JSON.parse(await readFile('contracts/download.json', 'utf8'));

function native(fetch) {
  return createClient({
    libraries: [],
    token: '1:fixture',
    durability: isolatedJournal(),
    fetch,
  });
}

it('rejects malformed download paths and oversized metadata before the file request', async () => {
  const { invalid, info } = await fixture();
  for (const result of [
    ...invalid.map((file_path) => ({ file_path })),
    info.result,
    { ...info.result, file_size: null },
  ]) {
    const urls = [];
    const client = await native(async (url) => {
      urls.push(url);
      return new Response(JSON.stringify({ ok: true, result }));
    });
    await assert.rejects(client.downloadTo('x', () => {}, { maxBytes: 3 }));
    assert.deepEqual(urls, ['https://api.telegram.org/bot1:fixture/getFile']);
  }
});

it('streams bounded file chunks in order and releases the reader on failure or cancellation', async () => {
  const { info, first, last } = await fixture();
  for (const mode of [
    'cancel',
    'complete',
    'short',
    'overflow',
    'sink',
    'partial',
  ]) {
    const abort = new globalThis.AbortController();
    const parts = mode === 'short' ? [first] : [first, last];
    let cancelled = false;
    const body = new globalThis.ReadableStream(
      {
        pull(controller) {
          const bytes = parts.shift();
          if (bytes) {
            controller.enqueue(Uint8Array.from(bytes));
          } else {
            controller.close();
          }
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 }
    );
    const requests = [];
    const client = await native(async (url, options) => {
      requests.push([url, options.redirect]);
      if (url.endsWith('/getFile')) {
        const result = { ...info.result };
        if (mode === 'overflow') {
          delete result.file_size;
        }
        return new Response(JSON.stringify({ ok: true, result }));
      }
      return new Response(body, { status: mode === 'partial' ? 206 : 200 });
    });
    assert.equal(client.capabilities()[0].operations.downloadTo, true);
    const output = [];
    const transfer = client.downloadTo(
      'x',
      async (chunk, signal) => {
        await Promise.resolve();
        signal.throwIfAborted();
        output.push(...chunk);
        if (mode === 'cancel') {
          abort.abort();
        }
        if (mode === 'sink') {
          throw new Error('private sink error');
        }
      },
      { signal: abort.signal, maxBytes: mode === 'overflow' ? 3 : 4 }
    );
    if (mode === 'complete') {
      assert.equal(await transfer, 4);
      assert.deepEqual(output, [...first, ...last]);
    } else {
      await assert.rejects(
        transfer,
        (error) => !/private|fixture/.test(error.message)
      );
      assert.deepEqual(output, mode === 'partial' ? [] : first);
      assert.equal(cancelled, mode !== 'short');
    }
    assert.equal(body.locked, false);
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[1], [
      'https://api.telegram.org/file/bot1:fixture/documents/f.bin',
      'error',
    ]);
  }
});

it('publishes a complete private CLI download once and cleans up partial files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'anygram-file-'));
  const output = join(dir, 'file');
  const { first, last } = await fixture();
  const save = (mode) => {
    const abort = new globalThis.AbortController();
    const client = {
      async downloadTo(id, consume, { signal, maxBytes }) {
        assert.equal(id, 'x');
        assert.equal(maxBytes, 16 * 1024 * 1024);
        await consume(Uint8Array.from(first), signal);
        if (mode === 'cancel') {
          abort.abort();
        } else if (mode !== 'short') {
          await consume(Uint8Array.from(last), signal);
        }
        return 4;
      },
    };
    return download(client, { file: 'x', output }, abort.signal);
  };
  try {
    await assert.rejects(save('cancel'));
    await assert.rejects(save('short'));
    assert.deepEqual(await readdir(dir), []);
    assert.deepEqual(await save('complete'), { bytes: 4 });
    await assert.rejects(save('complete'), { code: 'EEXIST' });
    assert.deepEqual(await readdir(dir), ['file']);
    assert.deepEqual([...(await readFile(output))], [...first, ...last]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
