#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
import { fragments } from './changesets.mjs';
const count = fragments().length;
const result = `has_changesets=${count > 0}\nchangeset_count=${count}\n`;
console.log(result);
if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, result);
}
