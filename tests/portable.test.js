import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as portable from '../src/portable.js';

it('replays all portable integers without IEEE-754 rounding', async () => {
  const rows = (await readFile('contracts/delivery.lino', 'utf8'))
    .trim()
    .split('\n')
    .slice(1);
  assert.equal(rows.length, 18);
  for (const line of rows) {
    const [name, ...items] = line.trim().split(/\s+/);
    const expected = items.pop();
    const args = items.map(Number);
    assert.equal(String(portable[name](...args)), expected);
  }
});
