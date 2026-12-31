import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { validateWorkarounds } from '../scripts/translator-guard.mjs';
import * as portable from '../src/portable.js';

it('replays all portable integers without IEEE-754 rounding', async () => {
  const rows = (await readFile('contracts/delivery.lino', 'utf8'))
    .trim()
    .split('\n')
    .slice(1);
  assert.equal(rows.length, 106);
  for (const line of rows) {
    const [name, ...items] = line.trim().split(/\s+/);
    const expected = items.pop();
    const args = items.map(Number);
    assert.equal(String(portable[name](...args)), expected);
  }
});

it('rejects missing, untracked and stale translator exceptions before generation', async () => {
  const ledger = await readFile('contracts/workarounds.lino', 'utf8');
  const version = JSON.parse(await readFile('package.json', 'utf8'))
    .devDependencies['@link-foundation/universal-translator'];
  assert.equal(validateWorkarounds(ledger, version), 'rules-103');
  assert.throws(() => validateWorkarounds(ledger, '0.0.0'));
  for (const broken of [
    ledger.replace(/ {2}upstream .*\r?\n/, ''),
    ledger.replace('issues/103', 'issues/0'),
    ledger.replace('tests/portable.test.js', 'missing.js'),
    ledger.replace(/ {2}retire .*\r?\n/, ''),
    `${ledger}  stage readRules\n`,
    `${ledger}finding unknown\n`,
    `${ledger}  fallback silent\n`,
  ]) {
    assert.throws(() => validateWorkarounds(broken, version));
  }
});
