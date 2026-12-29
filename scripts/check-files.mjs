import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { git } from './pr-comparison.mjs';

const files = git(['ls-files', '-z']).split('\0');
for (const file of files) {
  if (file.startsWith('docs/case-studies/') && file.includes('/data/')) {
    continue;
  }
  const docs = file.endsWith('.md');
  if (!docs && !/\.(?:[cm]?js|tsx?|py|sh|ya?ml)$/.test(file)) {
    continue;
  }
  const content = readFileSync(file, 'utf8');
  const limit = docs ? 2500 : 1500;
  if (content.trimEnd().split('\n').length > limit) {
    throw new Error(`${file} exceeds ${limit} lines`);
  }
  if (!docs || file.includes('/data/')) {
    continue;
  }
  if (file === 'README.md' && !/^## Development and evidence$/m.test(content)) {
    throw new Error('Missing development instructions');
  }
  const prose = content.replace(
    /^\x60\x60\x60[^\n]*\n[\s\S]*?^\x60\x60\x60/gm,
    ''
  );
  for (const [, link] of prose.matchAll(/\]\(([^()\s]+)\)/g)) {
    if (/^(?:#|[a-z]+:|\/\/)/i.test(link)) {
      continue;
    }
    const target = decodeURIComponent(link.split(/[?#]/)[0]);
    if (!existsSync(resolve(dirname(file), target))) {
      console.error(`${file} has broken link ${link}`);
      process.exitCode = 1;
    }
  }
}
