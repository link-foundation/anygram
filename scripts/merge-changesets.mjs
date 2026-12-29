#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { directory, fragments, formatFragment } from './changesets.mjs';
const all = fragments();
if (all.length > 1) {
  const bump = ['major', 'minor', 'patch'].find((type) =>
    all.some((entry) => entry.type === type)
  );
  console.log(`Using highest: ${bump}`);
  const body = all.map((entry) => entry.description).join('\n\n');
  writeFileSync(
    join(directory, `merged-${randomUUID()}.md`),
    formatFragment(bump, body),
    { flag: 'wx' }
  );
  for (const { path } of all) {
    unlinkSync(path);
  }
  console.log(`Merged ${all.length} changesets for a ${bump} release`);
} else {
  console.log('No merging needed');
}
