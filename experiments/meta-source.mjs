// Load only inventoried sources and check the Git object even for archived files.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'acorn';

export const root = 'docs/case-studies/issue-17';
export const repo = 'link-foundation/meta-sovereign';
const inventory = (await readFile(`${root}/applications.lino`, 'utf8'))
  .split(`application ${repo} `)[1]
  .split('\napplication ')[0];
export const revision = inventory.split(' ')[0];
const modules = new Map(
  Array.from(
    inventory.matchAll(/module "js\/src\/([^"]+)" (\w+)/g),
    ([, path, sha]) => [path, sha]
  )
);
// Shared HTTP middleware is outside the Telegram-specific file pattern.
modules.set(
  'server/account-scope.js',
  '2c7e27bfd532ef74fdaeb48487e37316681434a0'
);
modules.set(
  'sources/private-call-machine.js',
  '29272131881a3c0f5114b4f9dd7269f279fe193e'
);
modules.set('web/forum-topics.js', '1a9a865511277274d715a244472aa1a3791cdd24');
export const routes = [...modules].filter(([path]) =>
  path.startsWith('server/routes-telegram-')
);
modules.set('storage/durable.js', 'f606ddc7862f4708021290544f185b2a057b7e5a');
const archive = JSON.parse(
  await readFile(
    'docs/case-studies/issue-1/data/meta-telegram-source.json',
    'utf8'
  )
);
const cache = new Map(archive.files.map((file) => [file.sha, file.content]));

export async function source(path) {
  const sha = modules.get(path);
  assert.match(sha, /^[0-9a-f]{40}$/, path);
  if (!cache.has(sha)) {
    const response = await globalThis.fetch(
      `https://raw.githubusercontent.com/${repo}/${revision}/js/src/${path}`
    );
    assert.equal(response.status, 200, path);
    cache.set(sha, await response.text());
  }
  const code = cache.get(sha);
  assert.equal(
    createHash('sha1')
      .update(`blob ${Buffer.byteLength(code)}\0`)
      .update(code)
      .digest('hex'),
    sha,
    path
  );
  return code;
}
export const program = (code) =>
  parse(code, { ecmaVersion: 'latest', sourceType: 'module', locations: true })
    .body;
export const declaration = (statement) => statement.declaration ?? statement;

// Keep the original declarations and fail if a required one disappears.
export async function select(path, names) {
  const code = await source(path);
  const missing = new Set(names);
  const parts = [];
  for (const statement of program(code)) {
    const node = declaration(statement);
    if (node.type !== 'VariableDeclaration') {
      continue;
    }
    for (const part of node.declarations) {
      if (missing.delete(part.id.name)) {
        assert.equal(node.declarations.length, 1);
        parts.push(code.slice(statement.start, statement.end));
      }
    }
  }
  assert.deepEqual([...missing], [], path);
  return parts.join('\n');
}
export async function workspace(run) {
  const dir = await mkdtemp(join(tmpdir(), 'anygram-meta-'));
  async function install(path, code) {
    const file = join(dir, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, code, { flag: 'wx' });
    return pathToFileURL(file).href;
  }
  try {
    await install('package.json', '{"type":"module"}');
    return await run(install);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
