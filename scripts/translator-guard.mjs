import assert from 'node:assert/strict';
import { Parser } from 'links-notation';

// This is the complete set of permitted exceptions in the generator.
// Adding a record to the ledger alone must not authorize a new fallback.
export function validateWorkarounds(source, version) {
  const id = 'rules-103';
  const expected = new Map([
    [
      'upstream',
      ['https://github.com/link-foundation/universal-translator/issues/103'],
    ],
    ['affected', [`npm-${version}`, 'javascript', 'python']],
    ['stage', ['readRules']],
    [
      'reproduce',
      ['experiments/portable-probe.mjs', 'contracts/meta-stages.lino'],
    ],
    [
      'workaround',
      [
        'scripts/translate-portable.mjs',
        'portable-subset-without-custom-stages',
      ],
    ],
    ['test', ['tests/portable.test.js', 'contracts/delivery.lino']],
    ['retire', ['published-reader-passes-meta-stages-and-generated-parity']],
  ]);
  const [finding, ...rows] = new Parser().parse(source);
  const atoms = (row) =>
    row.values.map((value) => {
      assert.equal(value.values.length, 0);
      return value.id;
    });
  assert.deepEqual(atoms(finding), ['finding', id]);
  for (const row of rows) {
    assert.equal(row.values.length, 2);
    const [owner, field] = row.values;
    assert.deepEqual(atoms(owner), ['finding', id]);
    const [key, ...values] = atoms(field);
    assert.ok(expected.has(key), `Unknown or repeated workaround field ${key}`);
    assert.deepEqual(
      values,
      expected.get(key),
      `Unexpected workaround field ${key}`
    );
    expected.delete(key);
  }
  assert.deepEqual([...expected.keys()], [], 'Missing workaround evidence');
  return id;
}
