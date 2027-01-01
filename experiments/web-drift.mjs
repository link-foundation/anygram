// Compare only public source revisions. Never open a Telegram session here.
import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';

const rows = (
  await readFile('docs/case-studies/issue-17/web/surface.lino', 'utf8')
)
  .trim()
  .split('\n')
  .map((line) => line.split(' '));
const run = promisify(execFile);
const sources = rows.filter(([kind]) => kind === 'source');
assert.equal(sources.length, 4);
const changes = [];
for (const [, id, path, blob] of sources) {
  const [, , repo, revision] = rows.find(
    ([kind, client]) => kind === 'client' && client === id
  );
  const suffix = process.argv.includes('--pinned') ? `?ref=${revision}` : '';
  const { stdout } = await run(
    'gh',
    ['api', `repos/${repo}/contents/${path}${suffix}`, '--jq', '.sha'],
    { maxBuffer: 2048 }
  );
  if (stdout.trim() !== blob) {
    changes.push(`${repo} ${path}`);
  }
}
assert.deepEqual(
  changes,
  [],
  'Review the client source and repeat isolated selectors before enabling a changed build'
);
