#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { root, fragments, manifest } from './changesets.mjs';
import { captureVersionTree, syncVersionLock } from './version-lock.mjs';
const before = captureVersionTree(root);
if (fragments().length) {
  execFileSync('npm', ['exec', '--offline', '--', 'changeset', 'version'], {
    cwd: root,
    stdio: 'inherit',
  });
  syncVersionLock(root, before);
  if (
    captureVersionTree(root).manifest.version === manifest.version ||
    fragments().length
  ) {
    throw new Error('Changesets did not consume all pending releases');
  }
}
