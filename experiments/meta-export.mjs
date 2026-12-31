// Exercise the original HTTP table, background controller, history windows,
// media paths, writers and durable rename. No Telegram connection or desktop.
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Api, Anygram, createAdapter } from '../src/index.js';
import { encodeRecord, decodeRecord } from '../src/records.js';
import { metaExport } from '../examples/meta-export.mjs';
import { isolatedJournal } from '../tests/fixtures/durability.js';
import { source, select, workspace } from './meta-source.mjs';

async function original(install) {
  for (const name of [
    'history',
    'connection-error',
    'service-names',
    'media',
    'export',
    'export-run',
    'export-output',
    'export-paths',
    'export-markdown',
    'export-html',
    'export-window',
    'export-media',
    'export-shape',
    'export-target',
  ]) {
    const path = `sources/telegram-${name}.js`;
    await install(path, await source(path));
  }
  const durable = 'storage/durable.js';
  await install(durable, await source(durable));
  // The connection and credentials are supplied by this harness.
  await install(
    'sources/telegram-layer.js',
    'export const importTelegram=()=>{throw Error("unexpected SDK load")};'
  );
  const stickers = 'sources/telegram-stickers.js';
  await install(
    stickers,
    await select(stickers, ['connect', 'connected', 'failureOf'])
  );
  const routes = 'server/routes-telegram-export.js';
  const url = await install(routes, await source(routes));
  const { EXPORT_POSTS } = await import(url);
  const controller = await import(
    new globalThis.URL('../sources/telegram-export.js', url)
  );
  return { controller, routes: EXPORT_POSTS };
}

const self = { _: 'user', self: true, id: 55n, first_name: 'Fixture' };
const chat = '123';
const peer = { _: 'peerUser', user_id: 123n };
const today = Date.UTC(2026, 3, 12, 12) / 1000;
const file = (size) => ({
  _: 'messageMediaDocument',
  document: {
    _: 'document',
    id: 89n,
    access_hash: 1n,
    file_reference: new Uint8Array([2]),
    size,
    dc_id: 2,
    mime_type: 'text/plain',
    attributes: [],
  },
});
function message(id, date, media) {
  return {
    _: 'message',
    peer_id: peer,
    from_id: peer,
    id,
    date,
    message: id === 3 ? '<private>🙂\n'.repeat(36) : `entry ${id}`,
    media,
  };
}
function backend(f) {
  const rows = [
    message(3, today, file(3)),
    message(2, today - 1, file(1048577)),
    message(1, today - 14401),
  ];
  return createAdapter('mtproto', {
    async call(method, args) {
      f.calls.push(method);
      assert.ok(f.calls.length < 60);
      if (method === 'users.getUsers') {
        return [f.identity];
      }
      if (method === 'contacts.resolveUsername') {
        assert.equal(args.username, 'example');
        return {
          _: 'contacts.resolvedPeer',
          peer,
          users: [{ _: 'user', id: 123n, username: f.alias, access_hash: 1n }],
          chats: [],
        };
      }
      if (method === 'upload.getFile') {
        assert.equal(args.location.id, 89n);
        return {
          _: 'upload.file',
          bytes: new Uint8Array(f.short ? [1] : [1, 2, 3]),
        };
      }
      assert.equal(method, 'messages.getHistory');
      assert.equal(args.peer.user_id, 123n);
      assert.equal(args.limit, 100);
      if (f.block) {
        f.block.enter();
        await f.block.wait;
      }
      if (f.flood) {
        f.flood = false;
        throw new Error('FLOOD_WAIT_1');
      }
      const messages = f.wrong
        ? [{ ...rows[0], peer_id: { _: 'peerChat', chat_id: 123n } }]
        : rows.filter(
            (m) =>
              args.add_offset === 0 || !args.offset_id || m.id > args.offset_id
          );
      return { _: 'messages.messages', messages, users: [self], chats: [] };
    },
  });
}

async function setup(modules, style, home) {
  const f = {
    calls: [],
    identity: self,
    links: [],
    shown: [],
    allowed: true,
    clock: today * 1000,
    sleeps: [],
  };
  const client = new Anygram({
    durability: isolatedJournal(),
    adapters: [backend(f)],
  });
  const storeDir = join(home, 'store');
  await mkdir(storeDir);
  const account = metaExport({
    ...modules.controller,
    client,
    style,
    home,
    storeDir,
    outputRoot: home,
    userId: '55',
    authorize: ({ client: selected, userId }) =>
      selected === client && userId === '55' && f.allowed,
    resolvePeer: (id) =>
      new Api.InputPeerUser({ userId: BigInt(id), accessHash: 1n }),
    reveal: (path) => f.shown.push(path),
    store: {
      put(link) {
        f.links.push(link);
        if (!['running', 'cancelling'].includes(link.state)) {
          f.finished(link);
        }
        return Promise.resolve();
      },
    },
    now: () => f.clock,
    sleep: (ms) => {
      f.sleeps.push(ms);
      f.clock += ms;
    },
    queue: {
      run(key, priority, use) {
        assert.equal(priority, 'prefetch');
        return use();
      },
    },
  });
  async function post(method, body, expected = 200) {
    const [status, result] = await modules.routes[`export-${method}`](
      account,
      body
    );
    assert.equal(status, expected);
    return result;
  }
  const body = {
    chat,
    media: { files: true },
    formats: ['json', 'html', 'markdown'],
    sizeLimitMb: 1,
    maxLines: 32,
    scope: 'active',
    gapHours: 4,
  };
  async function start(name, patch = {}) {
    const folder = join(home, name);
    const done = new Promise((resolve) => {
      f.finished = resolve;
    });
    const answer = await post('start', { ...body, folder, ...patch });
    assert.equal(answer.ok, true, JSON.stringify(answer));
    assert.equal(answer.job.state, 'running');
    return { folder, done };
  }
  return { f, post, start, body, storeDir };
}

async function success(ctx, home) {
  const { f, post, start } = ctx;
  const defaults = await post('defaults');
  assert.equal(defaults.job, null);
  assert.ok(defaults.folder.startsWith(join(home, 'Downloads')));
  assert.equal((await post('reveal')).code, 'no-export');
  f.flood = true;
  const { folder, done } = await start('active');
  const end = await done;
  assert.equal(end.state, 'done', JSON.stringify(end));
  assert.deepEqual(
    [end.messages, end.files, end.skipped, end.failed, end.bytes],
    [2, 1, 1, 0, 3]
  );
  assert.deepEqual(f.sleeps, [1000]);
  assert.equal((await stat(folder)).mode & 0o077, 0);
  const { messages } = JSON.parse(
    await readFile(join(folder, 'result.json'), 'utf8')
  );
  assert.deepEqual(
    messages.map((m) => [m.source_chat, m.id]),
    [
      [chat, 2],
      [chat, 3],
    ]
  );
  assert.deepEqual(
    [...(await readFile(join(folder, messages[1].file)))],
    [1, 2, 3]
  );
  assert.match(
    await readFile(join(folder, 'messages.html'), 'utf8'),
    /&lt;private&gt;/
  );
  const parts = (await readdir(folder)).filter((name) => name.endsWith('.md'));
  assert.ok(parts.length >= 2);
  for (const name of parts) {
    const text = await readFile(join(folder, name), 'utf8');
    assert.ok(text.trimEnd().split('\n').length <= 32);
  }
  assert.equal((await post('status')).job.state, 'done');
  assert.equal((await post('reveal')).ok, true);
  assert.deepEqual(f.shown, [folder]);
  assert.equal(f.links[0].state, 'running');
  assert.equal(end.id, 'export:telegram:123');
  for (const format of ['lino', 'json']) {
    const path = join(home, `progress.${format}`);
    await writeFile(path, encodeRecord(f.links, format), { mode: 0o600 });
    assert.deepEqual(
      decodeRecord(await readFile(path, 'utf8'), format),
      f.links
    );
  }
}

async function refusals({ body, post, storeDir, f }, home) {
  const folder = join(home, 'denied');
  const request = { ...body, folder };
  for (const patch of [
    { chat: 'by title' },
    { from: '2026-02-30' },
    { from: '2026-03-01', to: '2026-02-28' },
    { maxLines: 31 },
    { gapHours: 169 },
    { sizeLimitMb: 4001 },
    { formats: ['json', 'json'] },
  ]) {
    assert.equal(
      (await post('start', { ...request, ...patch }, 400)).code,
      'bad-request'
    );
  }
  for (const patch of [
    { folder: 'relative' },
    { folder: join(storeDir, 'private') },
    { folder: join(dirname(home), 'elsewhere') },
    { chat: '9007199254740993' },
  ]) {
    assert.equal(
      (await post('start', { ...request, ...patch })).code,
      'export-unverified'
    );
  }
  f.allowed = false;
  for (const name of ['start', 'defaults', 'status', 'cancel', 'reveal']) {
    assert.equal((await post(name, request)).code, 'export-unverified');
  }
  f.allowed = true;
  assert.deepEqual(f.calls, []);
  for (const identity of [
    { ...self, bot: true },
    { ...self, id: 56n },
  ]) {
    f.identity = identity;
    assert.equal((await post('start', request)).code, 'export-unverified');
  }
  f.identity = self;
  await assert.rejects(stat(folder), { code: 'ENOENT' });
  await mkdir(folder);
  await writeFile(join(folder, 'result.json'), 'intact');
  assert.equal((await post('start', request)).code, 'export-unverified');
  assert.equal(await readFile(join(folder, 'result.json'), 'utf8'), 'intact');
  assert.ok(f.calls.every((method) => method === 'users.getUsers'));
  assert.deepEqual(f.links, []);
}

async function stop({ start, f, post, body }, home) {
  let release;
  const wait = new Promise((resolve) => {
    release = resolve;
  });
  const entered = new Promise((enter) => {
    f.block = { enter, wait };
  });
  const { done } = await start('cancel');
  await entered;
  try {
    assert.equal((await post('status')).job.state, 'running');
    assert.equal(
      (await post('start', { ...body, folder: join(home, 'race') })).code,
      'busy'
    );
    assert.equal((await post('reveal')).code, 'no-export');
    assert.equal((await post('cancel')).job.state, 'cancelling');
  } finally {
    release();
  }
  assert.equal((await done).state, 'cancelled');
  assert.equal((await post('reveal')).code, 'no-export');
  f.block = null;
}

async function faults({ start, f, post, body }) {
  f.wrong = true;
  const wrong = await (await start('wrong')).done;
  assert.equal(wrong.state, 'failed');
  assert.equal(wrong.messages, 0);
  assert.equal((await post('reveal')).code, 'no-export');
  f.wrong = false;
  f.short = true;
  const partial = await start('short');
  const end = await partial.done;
  assert.deepEqual([end.failed, end.files, end.bytes], [1, 0, 0]);
  assert.deepEqual(await readdir(join(partial.folder, 'files')), []);
  assert.equal((await post('reveal')).code, 'no-export');
  f.short = false;
  const window = await start('range', {
    scope: 'all',
    from: '2026-04-14',
    to: '2026-04-17',
    media: {},
  });
  const empty = await window.done;
  assert.deepEqual([empty.state, empty.messages, empty.bytes], ['done', 0, 0]);
  f.alias = 'Example';
  const byName = await start('username', {
    chat: 'https://t.me/Example',
    media: {},
  });
  const resolved = await byName.done;
  assert.deepEqual(
    [resolved.state, resolved.chat, resolved.messages, resolved.files],
    ['done', chat, 2, 0]
  );
  f.alias = 'another';
  const stale = await post('start', {
    ...body,
    folder: join(dirname(byName.folder), 'stale'),
    chat: '@example',
  });
  assert.equal(stale.code, 'export-unverified');
  assert.equal(
    f.calls.filter((x) => x === 'contacts.resolveUsername').length,
    2
  );
  assert.equal(f.shown.length, 1);
}

await workspace(async (install) => {
  const modules = await original(install);
  for (const style of ['gramjs', 'teleproto']) {
    const home = dirname(fileURLToPath(await install(`${style}/fixture`, '')));
    const ctx = await setup(modules, style, home);
    await refusals(ctx, home);
    await success(ctx, home);
    await stop(ctx, home);
    await faults(ctx);
    console.log(style, 'Meta Sovereign export routes and output checks passed');
  }
});
