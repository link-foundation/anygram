#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { directory, formatFragment } from './changesets.mjs';
import { manualRelease } from './release-options.mjs';
const { type, description } = manualRelease();
writeFileSync(
  join(directory, `manual-${randomUUID()}.md`),
  formatFragment(type, description),
  { flag: 'wx' }
);
