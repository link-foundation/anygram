// Generate review rows from both pinned documents. Group by subject, never
// interpret the existence of a test file as a completed design review.
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const input = (name) => readFile(`${process.argv[2]}/${name}.md`, 'utf8');
const principles = await input('code-architecture-principles-README');
const stack = await input('formal-ai-associative-tech-stack');
const hash = (text) => createHash('sha256').update(text).digest('hex');
const rows = [
  `principles f8a3d6ce6312b2e6f752bab43c4c28d003df3ae7 ${hash(principles)}`,
  `stack 49bdf1782cde7809c813923dcd38f4a55999bb48 ${hash(stack)}`,
];

const reviews = [
  [
    8,
    'src/client.js',
    'tests/durable-adapters.test.js',
    'Separate transport selection from application policy',
  ],
  [
    17,
    'src/web.d.ts',
    'tests/web-route.test.js',
    'Expose a narrow authenticated driver contract',
  ],
  [
    22,
    'src/status.js',
    'tests/durable-migration.test.js',
    'Only a newer revision advances the persisted status',
  ],
  [
    27,
    'src/receipts.js',
    'tests/durable-work.test.js',
    'Isolate side effects behind durable intent and reconciliation',
  ],
  [
    32,
    'src/cli/options.js',
    'tests/cli.test.js',
    'Reject ambiguous options and validate private profiles',
  ],
  [
    37,
    'src/recovery.js',
    'tests/durable-migration.test.js',
    'Keep one account journal with scoped delivery obligations',
  ],
  [
    45,
    'src/portable.js',
    'tests/portable.test.js',
    'Keep one small portable predicate per decision',
  ],
  [
    51,
    'src/cli/main.js',
    'tests/cli.test.js',
    'Use command streams with redacted errors and explicit exit codes',
  ],
  [
    66,
    'src/portable.js',
    'tests/portable.test.js',
    'Prefer pure numeric predicates. Use bounded iteration for streamed data to support cancellation',
  ],
  [
    86,
    'src/client.js',
    'tests/durable-adapters.test.js',
    'Compose transports and delegate through interfaces. Go and Rust do not need class inheritance',
  ],
];
const names = Array.from(
  principles.matchAll(/^- \*\*(.+?)\*\*/gm),
  (m) => m[1]
);
assert.equal(names.length, 86);
for (const [index, name] of names.entries()) {
  const [, file, test, reason] = reviews.find(([end]) => index < end);
  rows.push(
    `principle ${index + 1} ${JSON.stringify(name)} review ${file} ${test} "${reason}"`
  );
}
const boundaries = [
  'open journal transactions and offline backup require storage conformance',
  'open preserve existing journal generations during storage migration',
  'runtime src/cli/options.js tests/cli.test.js',
  'runtime src/cli/execute.js tests/cli.test.js',
  'generation scripts/translate-portable.mjs experiments/portable-probe.mjs',
  'open inspectable query evaluation has no execution boundary yet',
  'runtime src/cli/options.js tests/cli.test.js',
  'open human diagnostics need localization without changing machine error codes',
  'open subprocess lifecycle currently uses Go CommandContext',
  'research no personal browser captures in fixtures',
  'research directory discovery only',
  'open host owns isolated profiles and journal storage',
  'open no public query evaluator',
  'model evidence distinguishes observed and unknown outcomes',
  'model operation names and receipt identities have separate roles',
  'model source conversion uses Universal Translator',
  'development no agent dependency at runtime',
  'consumer examples/hive-mind.mjs tests/durable-migration.test.js',
];
const components = Array.from(stack.matchAll(/^### (.+)$/gm), (m) => m[1]);
assert.equal(components.length, boundaries.length);
for (const [i, name] of components.entries()) {
  rows.push(`component ${i + 1} ${JSON.stringify(name)} ${boundaries[i]}`);
}
await writeFile(
  'docs/case-studies/issue-17/architecture.lino',
  `${rows.join('\n')}\n`
);
