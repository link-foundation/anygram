import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { commands } from '../examples/telegram-command.mjs';

const run = promisify(execFile);
const patch = resolve('docs/case-studies/issue-17/telegram-bot.patch');
const name = 'anygram-command.mjs';
const read = async (path) => JSON.parse(await readFile(path, 'utf8'));
async function command(dir, op, style, scope, deny) {
  const cwd = await mkdtemp(join(dir, 'run-'));
  const env = { FIXTURE_STYLE: style, SCOPE: scope, DENY: deny };
  const {
    code = 0,
    stdout,
    stderr,
  } = await run(process.execPath, [join(dir, name), op], { cwd, env }).catch(
    (e) => e
  );
  assert.equal(stdout, '');
  if (deny === 'yes') {
    assert.equal(code, 1);
    assert.equal(stderr, 'Telegram command stopped\n');
    assert.deepEqual(await readdir(cwd), ['private']);
    return;
  }
  assert.equal(stderr, '', `${op} ${stderr}`);
  const { events, result } = await read(join(cwd, 'result.json'));
  assert.deepEqual(events.slice(0, 2), ['connect', 'users.getUsers']);
  assert.equal(events.at(-1), 'disconnect');
  const writes = events.filter(
    (event) =>
      event.startsWith('messages.send') || event === 'contacts.addContact'
  );
  if (op === 'history-to-markdown') {
    assert.equal(code, 0);
    assert.equal(result.phase, 'complete');
    const data = await read(join(cwd, 'export', 'result.json'));
    assert.deepEqual(
      data.rows.map((row) => row.id),
      scope === 'all' ? ['3', '4', '5'] : ['4', '5']
    );
    assert.deepEqual(writes, []);
  } else if (op === 'chat-users') {
    assert.equal(code, 2);
    assert.equal(result.visibility, 'partial');
    assert.equal(result.completeMembership, false);
    assert.deepEqual(
      result.users.map((u) => u.id),
      ['9007199254740993', '55', '42']
    );
    assert.deepEqual(writes, []);
  } else if (op === 'add-chat-users-to-contacts') {
    assert.equal(code, 0);
    assert.equal(result.status, 'preview');
    assert.deepEqual(result.ids, ['9007199254740993']);
    assert.deepEqual(writes, []);
  } else {
    assert.equal(code, 2);
    assert.equal(result.status, 'uncertain');
    assert.deepEqual(writes, [
      op === 'send-start' ? 'messages.sendMessage' : 'messages.sendMedia',
    ]);
  }
}
export async function cutover(source) {
  const cwd = await mkdtemp(join(tmpdir(), 'anygram-cutover-'));
  try {
    const originals = [...commands, 'utils'];
    for (const file of originals) {
      await writeFile(join(cwd, `${file}.mjs`), await source(file));
    }
    await run('git', ['apply', patch], { cwd });
    await symlink(resolve('.'), join(cwd, 'anygram'), 'junction');
    const host = new globalThis.URL('./telegram-host.mjs', import.meta.url);
    await writeFile(
      join(cwd, 'anygram-host.mjs'),
      `export * from ${JSON.stringify(host.href)}`
    );
    for (const style of ['gramjs', 'teleproto']) {
      for (const op of commands) {
        await command(cwd, op, style, 'active', 'no');
      }
      await command(cwd, 'history-to-markdown', style, 'all', 'no');
      await command(cwd, 'send-start', style, 'active', 'yes');
    }
    await run('git', ['apply', '-R', patch], { cwd });
    assert.ok(!(await readdir(cwd)).includes(name));
    for (const file of originals) {
      assert.deepEqual(
        await readFile(join(cwd, `${file}.mjs`)),
        await source(file)
      );
    }
    console.log('16 isolated command cutovers and reverse patch checked');
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
