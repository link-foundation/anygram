// Pass the pinned checkout's absolute js/src/index.js to test source instead.
import { readFile } from 'node:fs/promises';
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
} else {
  // Remove the compatibility guard once upstream #103 is resolved.
  assert.throws(() => readRules(ruleText), /has no field "rule"/);
}
const languages = ['javascript', 'python', 'go', 'rust'];
console.log('profiles', translator.languages().length);
for (const from of languages) {
  const input = translate(source, 'javascript', from);
  for (const to of languages) {
    const output = translate(input, from, to);
    assert.equal(output.match(/\breturn\b/g)?.length, 11, `${from} -> ${to}`);
    assert.equal(
      output,
      translate(source, 'javascript', to),
      `unstable ${from} -> ${to}`
    );
    console.log(from, to, output.length);
  }
}
