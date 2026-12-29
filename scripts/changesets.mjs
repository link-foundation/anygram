import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getJsRoot, parseJsRootConfig } from './js-paths.mjs';

export const root = getJsRoot({ jsRoot: parseJsRootConfig() });
export const directory = join(root, '.changeset');
export const manifest = JSON.parse(
  readFileSync(join(root, 'package.json'), 'utf8')
);
export const isFragment = (path) =>
  /^\.changeset\/(?!README\.md$)[^/]+\.md$/.test(path);

export function parseFragment(text, name = manifest.name) {
  const match =
    /^---\r?\n(['"]?)([^'":\s]+)\1:[ \t]+(patch|minor|major)[ \t]*\r?\n---\r?\n([\s\S]+)$/.exec(
      text
    );
  if (
    !match ||
    match[2] !== name ||
    !match[4].replace(/<!--[\s\S]*?(?:-->|$)/g, '').trim()
  ) {
    throw new Error(
      `Expected a single ${name} patch, minor or major changeset and a non-empty description`
    );
  }
  return { type: match[3], description: match[4].trim() };
}

export function fragments() {
  return readdirSync(directory)
    .filter((file) => isFragment(`.changeset/${file}`))
    .sort()
    .map((file) => {
      const path = join(directory, file);
      return { path, ...parseFragment(readFileSync(path, 'utf8')) };
    });
}

export function formatFragment(type, description) {
  const content = `---\n'${manifest.name}': ${type}\n---\n\n${description}\n`;
  parseFragment(content);
  return content;
}
