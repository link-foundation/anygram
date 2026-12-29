#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { root } from './changesets.mjs';
import { captureVersionTree, syncVersionLock } from './version-lock.mjs';
import { manualRelease } from './release-options.mjs';

const { type, description } = manualRelease();
const before = captureVersionTree(root);
execFileSync(
  'npm',
  ['version', type, '--no-git-tag-version', '--ignore-scripts'],
  { cwd: root, stdio: 'inherit' }
);
syncVersionLock(root, before);
const { version } = captureVersionTree(root).manifest;
const path = join(root, 'CHANGELOG.md');
const log = readFileSync(path, 'utf8');
const position = log.match(/^## /m)?.index ?? log.length;
const section = type[0].toUpperCase() + type.slice(1);
const entry = `## ${version}\n\n### ${section} Changes\n\n- ${description}\n\n`;
writeFileSync(path, log.slice(0, position) + entry + log.slice(position));
