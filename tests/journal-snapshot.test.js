import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { FileJournal, snapshotJournal } from '../src/index.js';
import { decodeRecord } from '../src/records.js';
import { digest, journal, pack, unpack } from '../src/journal.js';
import { runCommand, render } from '../src/cli/execute.js';

async function fixture(run) {
  const home = await mkdtemp(join(tmpdir(), 'anygram-offline-'));
  const source = join(home, 'source');
  const output = join(home, 'backup');
  const restored = join(home, 'restored');
  try {
    const store = new FileJournal(source);
    const key = `${digest('account')}/inbox`;
    store.transaction(key, (state) =>
      Object.assign(state, {
        version: 1,
        offset: 123,
        created: 20,
        update: pack({ id: 9007199254740993n, text: 'private' }),
      })
    );
    const stateFile = join(source, digest(key), '1', 'state');
    await writeFile(join(source, 'personal.session'), 'never include me');
    await run({ source, output, restored, store, key, stateFile, home });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

it('copies only committed generations and supports independent offline upgrade and rollback', () =>
  fixture(async ({ source, output, restored, store, key }) => {
    const value = '🙂'.repeat(160000);
    store.transaction('media', (state) => {
      state.value = value;
    });
    store.transaction('media', (state) => {
      state.done = false;
    });
    await mkdir(join(source, digest(key), '1', 'staging'));
    const result = await snapshotJournal(source, { output });
    assert.equal(result.sections, 2);
    assert.match(result.checksum, /^[0-9a-f]{64}$/u);
    assert.deepEqual(
      (await readdir(output)).sort(),
      [digest(key), digest('media')].sort()
    );
    assert.deepEqual(await readdir(join(output, digest(key), '1')), ['state']);
    assert.deepEqual(await readdir(join(output, digest('media'))), ['2']);
    assert.deepEqual(
      await snapshotJournal(output, {
        checksum: result.checksum,
        output: restored,
      }),
      result
    );
    const copy = new FileJournal(restored);
    const upgraded = journal(
      { durability: { account: 'account', store: copy } },
      {}
    );
    upgraded.transaction('inbox', (state) => {
      assert.equal(state.version, 2);
      assert.equal(state.created, 20);
      assert.equal(state.offset, 123);
      assert.equal(unpack(state.update).id, 9007199254740993n);
      state.offset++;
    });
    copy.transaction('media', (state) =>
      assert.deepEqual(state, { value, done: false })
    );
    assert.equal(
      store.transaction(key, (state) => state.version),
      1
    );
    assert.deepEqual(
      await snapshotJournal(output, { checksum: result.checksum }),
      result
    );
    await assert.rejects(
      snapshotJournal(restored, { checksum: result.checksum }),
      /checksum/u
    );
  }));

it('rejects corruption, aliasing, unsafe paths and cancellation without publishing a draft', () =>
  fixture(async ({ home, source, output, store, stateFile }) => {
    const checksum = '0'.repeat(64);
    await assert.rejects(
      snapshotJournal(source, { output, checksum }),
      /checksum/u
    );
    await assert.rejects(
      snapshotJournal(source, { output: join(source, 'child') }),
      /inside/u
    );
    await assert.rejects(
      snapshotJournal(source, {
        output,
        signal: globalThis.AbortSignal.abort(),
      }),
      { name: 'AbortError' }
    );
    assert.deepEqual(await readdir(home), ['source']);
    await mkdir(output, { mode: 0o700 });
    await assert.rejects(
      snapshotJournal(source, { output }),
      /already exists/u
    );
    await rm(output, { recursive: true });
    store.transaction('large', (state) => {
      state.value = 'x'.repeat(300000);
    });
    const folder = join(source, digest('large'), '1');
    const name = (await readFile(join(folder, 'state'), 'utf8')).split('\n')[1];
    await writeFile(join(folder, name), 'wrong');
    await assert.rejects(
      snapshotJournal(source, { output }),
      /Corrupt journal chunk/u
    );
    await rm(join(source, digest('large')), { recursive: true });
    if (process.platform !== 'win32') {
      await chmod(stateFile, 0o644);
      await assert.rejects(snapshotJournal(source, { output }), /private/u);
      await rm(stateFile);
      await symlink(join(source, 'personal.session'), stateFile);
      await assert.rejects(snapshotJournal(source, { output }), /private/u);
    }
    assert.deepEqual(await readdir(home), ['source']);
  }));

it('discards an interrupted copy and rejects concurrent generation changes', () =>
  fixture(async ({ source, output, home, store, key }) => {
    for (const cancel of [true, false]) {
      const controller = new globalThis.AbortController();
      const { signal } = controller;
      const check = signal.throwIfAborted.bind(signal);
      let injected = false;
      // Inject at the first cancellation checkpoint after a section is staged.
      signal.throwIfAborted = () => {
        const stage = readdirSync(home).find((name) =>
          name.startsWith('.anygram-')
        );
        if (
          !injected &&
          stage &&
          readdirSync(join(home, stage)).includes(digest(key))
        ) {
          injected = true;
          if (cancel) {
            controller.abort();
          } else {
            store.transaction(key, (state) => {
              state.offset++;
            });
          }
        }
        check();
      };
      await assert.rejects(
        snapshotJournal(source, { output, signal }),
        cancel ? { name: 'AbortError' } : /Journal changed|ENOENT/u
      );
      assert.equal(injected, true);
      assert.deepEqual(await readdir(home), ['source']);
    }
  }));

it('requires explicit whole-store consent and a trusted restore digest without loading a profile', () =>
  fixture(async ({ source, output, restored }) => {
    const command = (action, ...args) =>
      runCommand(['journal', action, '--directory', source, ...args], {
        env: {},
        create: () => assert.fail('Unexpected client'),
      });
    const write = ['--write', '--confirm', '--output', output];
    await assert.rejects(
      command('backup', '--output', output, '--write'),
      TypeError
    );
    await assert.rejects(
      command('backup', ...write, '--account', 'personal'),
      TypeError
    );
    await assert.rejects(command('restore', ...write), TypeError);
    await assert.rejects(command('verify', '--checksum', 'xyz'), TypeError);
    assert.equal(
      (await command('backup', '--dry-run', '--output', output)).value.dryRun,
      true
    );
    const result = await command('backup', ...write);
    const text = render(result);
    assert.doesNotMatch(text, /private|personal|never include me|9007199/u);
    assert.deepEqual(decodeRecord(text), result.value);
    const check = ['--checksum', result.value.checksum];
    const verified = await command('verify', ...check, '--format', 'json');
    assert.deepEqual(JSON.parse(render(verified)), result.value);
    const copy = await runCommand([
      'journal',
      'restore',
      '--directory',
      output,
      '--output',
      restored,
      '--write',
      '--confirm',
      ...check,
    ]);
    assert.deepEqual(copy, result);
  }));

for (const chunked of [false, true]) {
  it(`rejects duplicate cursor fields in a ${chunked ? 'chunked' : 'plain'} journal before publishing or resuming`, () =>
    fixture(async ({ stateFile, source, output, home, store, key }) => {
      const payload = Buffer.from(
        String.raw`{"offset":4,"offs\u0065t":7,"notes":"private"}`
      );
      if (chunked) {
        const name = digest(payload);
        await writeFile(join(stateFile, '..', name), payload, { mode: 0o600 });
        await writeFile(stateFile, `#anygram-1\n${name}`);
      } else {
        await writeFile(stateFile, payload);
      }
      await assert.rejects(
        snapshotJournal(source, { output }),
        /Invalid journal section/u
      );
      assert.deepEqual(await readdir(home), ['source']);
      assert.throws(
        () =>
          store.transaction(key, () =>
            assert.fail('invalid state reached consumer')
          ),
        /Invalid journal section/u
      );
    }));
}

it('rejects a repeated author table before replacing community ownership', async () => {
  const { CommunityState } =
    await import('../examples/community-posts-state.js');
  const community = new CommunityState({
    load: async () => '{"version":1,"users":{"1":{"postId":4}},"users":{}}',
  });
  await assert.rejects(community.load(), /Invalid community journal/u);
});
