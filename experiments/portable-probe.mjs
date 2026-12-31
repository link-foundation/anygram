// Pass the pinned checkout's absolute js/src/index.js to test source instead.
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
const { createTranslator, readRules } = await import(
  process.argv[2] || '@link-foundation/universal-translator'
);
const translator = createTranslator();
const ruleText = await readFile('contracts/meta-stages.lino', 'utf8');
const source = (await readFile('src/portable.js', 'utf8'))
  .replace(/^export /gm, '')
  .split('\n')
  .slice(1)
  .join('\n');
const sample = 'say("greeting");';
const translate = (code, from, to, rules) =>
  (rules ? translator.withRules(rules) : translator).translate(code, from, to);
const direct = translate(sample, 'javascript', 'python');
assert.match(direct, /greeting/);
// The documented partial example can retain untranslated input. Generation
// uses strict translation and must never publish a partially translated file.
const unsupported = [
  'x = 1\nwith open(f) as g:\n    y = 2\n',
  'python',
  'javascript',
];
const partial = translator.translatePartial(...unsupported);
assert.equal(partial.complete, false);
assert.deepEqual(
  partial.errors.map(({ line }) => line),
  [2]
);
assert.throws(() => translator.translate(...unsupported), /line 2/);
const rule = {
  concept: 'Call',
  field: 'callee',
  language: 'javascript',
  find: 'notify',
  replace: 'first',
};
const conflict = { ...rule, replace: 'second' };
if (process.argv[2]) {
  const rules = readRules(ruleText);
  assert.match(
    translate(sample, 'javascript', 'python', rules),
    /print\(['"]hi['"](?:, end="")?\)/
  );
  const rename = readRules(
    ruleText.slice(
      ruleText.indexOf('parsed:'),
      ruleText.indexOf('generalized:')
    )
  );
  const changed = translate(
    '// notify\nnotify("notify");\nnotifyOther("notify");',
    'javascript',
    'javascript',
    rename
  );
  assert.match(changed, /console\.log\("notify"\)/);
  assert.match(changed, /notifyOther/);
  assert.match(changed, /\/\/ notify/);
  assert.equal(translate(changed, 'javascript', 'javascript', rename), changed);
  // Rules operate on the current node value in declaration order.
  const input = 'notify("🤖");\nnotifyOther("text");';
  for (const parsed of [
    [rule, conflict],
    [conflict, rule],
  ]) {
    const { text, complete, lineMap, regionMap } = translator
      .withRules({ parsed })
      .translatePartial(input, 'javascript', 'javascript');
    assert.equal(complete, true);
    assert.equal(text.trim(), input.replace('notify', parsed[0].replace));
    assert.deepEqual(lineMap, [
      [0, 0],
      [1, 1],
    ]);
    // The renamed call changes the UTF-8 offsets of both quoted arguments.
    const span = (value, { start, end }) =>
      Buffer.from(value).subarray(start, end).toString();
    for (const token of ['"🤖"', '"text"']) {
      assert.ok(
        regionMap.some(
          ({ source, target }) =>
            span(input, source) === token && span(text, target) === token
        ),
        token
      );
    }
  }
  assert.throws(
    () =>
      translator.withRules({
        parsed: [{ ...rule, field: 'unknown' }],
      }),
    /declared word field/
  );
} else {
  // Remove the compatibility guard once upstream #103 is resolved.
  assert.throws(() => readRules(ruleText), /has no field "rule"/);
  assert.throws(
    () => translator.withRules({ parsed: [rule] }),
    /Unknown rule stage "parsed"/
  );
}
const languages = ['javascript', 'python', 'go', 'rust'];
const batch = [];
const expected = [];
console.log('profiles', translator.languages().length);
for (const from of languages) {
  const input = translate(source, 'javascript', from);
  for (const to of languages) {
    const output = translate(input, from, to);
    batch.push({ source: input, from, to });
    expected.push({ translation: output });
    assert.equal(output.match(/\breturn\b/g)?.length, 12, `${from} -> ${to}`);
    assert.equal(
      output,
      translate(source, 'javascript', to),
      `unstable ${from} -> ${to}`
    );
    console.log(from, to, output.length);
  }
}
// A batch with individual failures also exits successfully. Compare every
// entry, including output order and whitespace, without executing the output.
if (process.argv[3]) {
  const rust = (args, input) =>
    execFileSync(process.argv[3], args, { input, encoding: 'utf8' });
  const results = JSON.parse(
    rust(['translate-batch', '-'], JSON.stringify(batch))
  );
  assert.deepEqual(results, expected);
  const staged = rust(
    [
      'translate',
      'javascript',
      'python',
      '-',
      '--rules',
      'contracts/meta-stages.lino',
      '--all-or-nothing',
    ],
    sample
  );
  assert.equal(
    staged.trim(),
    translate(sample, 'javascript', 'python', readRules(ruleText)).trim()
  );
  console.log(
    'Rust engine matched',
    results.length,
    'translations and staged rules'
  );
}
