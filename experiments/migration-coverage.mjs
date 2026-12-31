// Compare runtime case names as a multiset. A replacement test cannot hide a
// deleted one. Separately track the assertions inside each source file.
import { parse } from 'acorn';
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const manifest = 'contracts/migrations.lino';
const digest = (text) => createHash('sha256').update(text).digest('hex');
const groups = ['apps', 'durable', 'account'];

function cases(group, tap) {
  assert.ok(groups.includes(group));
  const names = [];
  for (const line of tap.trim().split(/\r?\n/)) {
    if (line.startsWith('ok ')) {
      assert.match(line, /^ok \d+ - .+/u);
      assert.doesNotMatch(line, /#\s*(?:skip|todo)\b/iu);
      names.push(line.replace(/^ok \d+ - /u, ''));
    } else if (!line.startsWith('# Subtest:')) {
      assert.doesNotMatch(line, /^not ok|^Bail out!|\b\w*warning\s*:/iu);
    }
  }
  assert.ok(names.length > 0);
  for (const key of ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo']) {
    const expected = ['pass', 'tests'].includes(key) ? names.length : 0;
    assert.match(tap, new RegExp(`^# ${key} ${expected}\\r?$`, 'mu'));
  }
  return names.sort().map((name) => `case ${group} "${name}"`);
}

function assertions(source) {
  const tree = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  const calls = [];
  function visit(node) {
    if (!node || typeof node !== 'object') {
      return;
    }
    const fn = node.callee;
    if (
      node.type === 'CallExpression' &&
      (fn.name === 'assert' || fn.object?.name === 'assert')
    ) {
      calls.push(source.slice(node.start, node.end));
    }
    for (const child of Object.values(node)) {
      visit(child);
    }
  }
  visit(tree);
  assert.ok(calls.length);
  return `${calls.length} ${digest(JSON.stringify(calls))}`;
}

async function sources() {
  const paths = [];
  for (const [directory, pattern] of [
    [
      'tests',
      /^(?:(?:durable|community|terminal|follow)-.+|telegram-(?:contacts|greetings|history|session)|archive|account-participants)\.test\.js$/u,
    ],
    [
      'experiments',
      /^(?:hive-.+|meta-.+|telegram-commands|community-cutover|follow-(?:cutover|links))\.mjs$/u,
    ],
  ]) {
    for (const file of await readdir(directory)) {
      if (pattern.test(file)) {
        paths.push(`${directory}/${file}`);
      }
    }
  }
  const rows = [];
  for (const path of paths.sort()) {
    const source = (await readFile(path, 'utf8')).replaceAll('\r\n', '\n');
    rows.push(`assertions ${path} ${assertions(source)}`);
  }
  return rows;
}

function controls() {
  const tap =
    'ok 1 - case\n# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n';
  assert.equal(cases('apps', tap).length, 1);
  for (const change of [
    '# SKIP',
    '# TODO',
    '\n# (node:2) ExperimentalWarning: unavailable',
    '\nnot ok 2 - missing',
  ]) {
    assert.throws(() => cases('apps', tap.replace('case', `case ${change}`)));
  }
  assert.notEqual(
    assertions('assert.ok(a);assert.ok(b)'),
    assertions('assert.ok(a)')
  );
  assert.notEqual(assertions('assert.ok(a)'), assertions('assert.ok(b)'));
}

controls();
const [mode, ...paths] = process.argv.slice(2);
if (mode === '--record') {
  assert.equal(paths.length, groups.length);
  const lines = ['coverage 1', ...(await sources())];
  for (const [index, group] of groups.entries()) {
    lines.push(...cases(group, await readFile(paths[index], 'utf8')));
  }
  await writeFile(manifest, `${lines.join('\n')}\n`);
} else {
  const rows = (await readFile(manifest, 'utf8')).trimEnd().split(/\r?\n/);
  assert.equal(rows.shift(), 'coverage 1');
  assert.deepEqual(
    await sources(),
    rows.filter((row) => row.startsWith('assertions '))
  );
  assert.equal(paths.length, 1);
  const actual = cases(mode, await readFile(paths[0], 'utf8'));
  assert.deepEqual(
    actual,
    rows.filter((row) => row.startsWith(`case ${mode} `))
  );
  console.log(mode, actual.length, 'named migration cases verified');
}
