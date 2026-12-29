#!/usr/bin/env node
import { getPrComparison, getPrChanges, git } from './pr-comparison.mjs';
import { classify } from './detect-code-changes.mjs';
import { isFragment, parseFragment } from './changesets.mjs';
const comparison = getPrComparison();
const changes = getPrChanges(comparison);
const paths = changes.flatMap(({ path, oldPath }) =>
  oldPath ? [oldPath, path] : [path]
);
const added = [];
for (const { path, oldPath, status } of changes) {
  if (isFragment(oldPath) || (isFragment(path) && status !== 'A')) {
    throw new Error('Keep existing pending changesets intact');
  }
  if (isFragment(path)) {
    parseFragment(git(['show', `${comparison.head}:${path}`]));
    added.push(path);
  }
}
if (
  added.length > 1 ||
  (classify(paths)['any-code-changed'] && !added.length)
) {
  throw new Error(
    'A code PR must add exactly one changeset. Run npm run changeset.'
  );
}
console.log(
  added.length ? 'New changeset validated' : 'No release changeset required'
);
