// Exercise the pinned command bodies verbatim with an isolated utils.mjs.
import { cutover } from './telegram-cutover.mjs';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
const repo = 'konard/telegram-bot';
const pin = 'a8829163a1fb563caa3c508ffedfba9b56591f87';
const inventory = (
  await readFile('docs/case-studies/issue-17/applications.lino', 'utf8')
)
  .split(`application ${repo} `)[1]
  .split('\napplication ')[0];
assert.equal(inventory.split('\n')[0], `${pin} ${pin}`);
const cases = [
  ['history-to-markdown'],
  ['history-to-markdown', '--all'],
  ['chat-users'],
  ['add-chat-users-to-contacts', '--chat', '@fixture'],
  ['message-members', '1'],
  ['send-greeting-sticker'],
  ['send-start'],
];
const cache = new Map();
async function source(name) {
  const path = `${name}.mjs`;
  const line = inventory.split('\n').find((row) => row.includes(`"${path}"`));
  const [sha, current] = line.trim().split(' ').slice(-2);
  assert.equal(sha, current);
  if (!cache.has(name)) {
    if (process.argv[2]) {
      cache.set(name, await readFile(join(process.argv[2], path)));
    } else {
      const response = await globalThis.fetch(
        `https://raw.githubusercontent.com/${repo}/${pin}/${path}`
      );
      assert.equal(response.status, 200);
      cache.set(name, Buffer.from(await response.arrayBuffer()));
    }
  }
  const bytes = cache.get(name);
  assert.equal(
    createHash('sha1')
      .update(`blob ${bytes.length}\0`)
      .update(bytes)
      .digest('hex'),
    sha,
    path
  );
  return bytes;
}
const read = async (path) => JSON.parse(await readFile(path, 'utf8'));
async function checkOutput(dir, name, all, calls, stdout) {
  const data = join(dir, 'data');
  const methods = calls.map(([method]) => method);
  const writes = calls.filter(([method]) => method.startsWith('messages.send'));
  const expected = {
    'send-start': ['messages.sendMessage', '42'],
    'message-members': ['messages.sendMedia', '9007199254740993'],
    'send-greeting-sticker': ['messages.sendMedia', '56'],
  }[name];
  assert.deepEqual(writes, expected ? [expected] : []);
  if (name === 'history-to-markdown') {
    const [folder] = await readdir(data);
    assert.match(folder, /^history-55-/);
    const part = await read(join(data, folder, 'history-1.json'));
    assert.deepEqual(
      part.messages.map((m) => m.id),
      all ? [3, 4, 5] : [4, 5]
    );
    const md = await readFile(join(data, folder, 'history-1.md'), 'utf8');
    assert.match(md, /@alice/);
    assert.match(md, /latest 👋/);
    assert.equal(md.includes('previous'), all);
  } else if (name === 'chat-users') {
    const rows = await read(join(data, 'fixture', 'users.json'));
    assert.ok(methods.includes('channels.getParticipants'));
    assert.deepEqual(rows.map((r) => String(r.id)).sort(), [
      '42',
      '55',
      '9007199254740993',
    ]);
  } else if (name === 'add-chat-users-to-contacts') {
    const path = join(data, 'fixture');
    const [file] = await readdir(path);
    const report = await read(join(path, file));
    assert.equal(report.mode, 'dry-run');
    assert.equal(report.counts.added, 0);
    assert.deepEqual(
      report.results.map((r) => r.id),
      ['9007199254740993']
    );
  } else if (name === 'message-members') {
    // Reproduce the unverified upstream success, never use this cache as evidence.
    assert.match(stdout, /sent to @alice/);
    assert.deepEqual(Object.keys(await read(join(data, 'greetCache.json'))), [
      '9007199254740993',
    ]);
  } else if (name === 'send-start') {
    assert.match(stdout, /Sent \/start/);
  }
}
async function run(style, [name, ...args]) {
  const cwd = await mkdtemp(join(tmpdir(), 'anygram-command-'));
  try {
    const commands =
      name === 'message-members' ? [name, 'send-greeting-sticker'] : [name];
    for (const command of commands) {
      await writeFile(join(cwd, `${command}.mjs`), await source(command));
    }
    const url = new globalThis.URL('./telegram-fixture.mjs', import.meta.url);
    await writeFile(
      join(cwd, 'utils.mjs'),
      `export * from ${JSON.stringify(url.href)}`
    );
    const { stdout, stderr } = await promisify(execFile)(
      process.execPath,
      [`${name}.mjs`, ...args],
      {
        cwd,
        env: { FIXTURE_STYLE: style, TELEGRAM_CHAT_USERNAME: '@fixture' },
      }
    );
    assert.equal(stderr, '');
    const calls = await read(join(cwd, 'calls.json'));
    await checkOutput(cwd, name, args.includes('--all'), calls, stdout);
    return [
      `  command ${JSON.stringify([name, ...args].join(' '))}`,
      ...calls.map(([method, key]) =>
        ['    call', method, key].filter(Boolean).join(' ')
      ),
    ];
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
const expected = await readFile(
  'docs/case-studies/issue-17/telegram-commands.lino',
  'utf8'
);
for (const style of ['gramjs', 'teleproto']) {
  const trace = [
    'telegram-command-traces 1',
    `  revision ${pin}`,
    '  account synthetic-user 55',
    '  transport injected-mtproto',
    '  route gramjs teleproto',
  ];
  for (const scenario of cases) {
    trace.push(...(await run(style, scenario)));
  }
  assert.equal(`${trace.join('\n')}\n`, expected);
  console.log(style, cases.length, 'telegram-bot command cases passed');
}
await cutover(source);
