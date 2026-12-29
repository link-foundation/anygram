#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { git } from './pr-comparison.mjs';
import { root, manifest } from './changesets.mjs';
import { values } from './release-options.mjs';
import { captureVersionTree } from './version-lock.mjs';
import { retryRead } from './github-api.mjs';

const head = git(['rev-parse', 'HEAD']).trim();
if (head !== process.env.GITHUB_SHA || git(['status', '--porcelain'])) {
  throw new Error('Release requires a clean checkout of the tested SHA');
}
if (values.mode === 'changeset') {
  await import('./merge-changesets.mjs');
  await import('./changeset-version.mjs');
} else if (values.mode === 'instant') {
  await import('./instant-version-bump.mjs');
} else {
  throw new Error('Unknown version mode');
}
const { version } = captureVersionTree(root).manifest;
if (version === manifest.version) {
  throw new Error('Version did not change');
}
execFileSync(
  resolve('node_modules/.bin/prettier'),
  ['--write', resolve(root, 'CHANGELOG.md')],
  { stdio: 'inherit' }
);
git([
  'add',
  '--',
  ...['CHANGELOG.md', 'package.json', 'package-lock.json', '.changeset'].map(
    (file) => resolve(root, file)
  ),
]);
const tree = git(['write-tree']).trim();
const message = `chore: version packages v${version}`;

// A rerun can resume only an identical, already pushed version commit.
// Never rebase or pull untested source into a publishing job.
const remote = await retryRead(() => {
  git(['fetch', '--no-tags', 'origin', 'refs/heads/main']);
  return git(['rev-parse', 'FETCH_HEAD']).trim();
});
if (remote !== head) {
  if (
    git(['show', '-s', '--format=%P%n%T%n%s', remote]).trim() !==
    [head, tree, message].join('\n')
  ) {
    throw new Error(
      'main moved. Run release validation on the latest main commit.'
    );
  }
  git(['checkout', '--detach', remote]);
  console.log(`Resuming v${version}`);
} else {
  git([
    '-c',
    'user.name=github-actions[bot]',
    '-c',
    'user.email=41898282+github-actions[bot]@users.noreply.github.com',
    'commit',
    '-m',
    message,
  ]);
  // Scope the GitHub credential helper to this single push.
  execFileSync(
    'git',
    [
      '-c',
      'credential.helper=',
      '-c',
      'credential.helper=!gh auth git-credential',
      'push',
      'origin',
      'HEAD:refs/heads/main',
    ],
    { stdio: 'inherit' }
  );
}
