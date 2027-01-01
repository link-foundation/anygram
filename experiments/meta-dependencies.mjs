// Import the pinned routers with only the validators and constants they use.
// Never load the application's credential discovery, network or storage layer.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { posix, resolve } from 'node:path';
import { declaration, program, routes, source } from './meta-source.mjs';
import { router } from './meta-operations.mjs';

function names(node, result = new Set()) {
  if (node.type === 'Identifier') {
    result.add(node.name);
  }
  for (const [key, child] of Object.entries(node)) {
    if (!node.computed && (key === 'key' || key === 'property')) {
      continue;
    }
    if (Array.isArray(child)) {
      for (const entry of child) {
        if (entry?.type) {
          names(entry, result);
        }
      }
    }
    if (child?.type) {
      names(child, result);
    }
  }
  return result;
}
function moduleParts(code) {
  const parts = new Map();
  for (const statement of program(code)) {
    const node = declaration(statement);
    if (statement.type === 'ExportNamedDeclaration') {
      for (const spec of statement.specifiers) {
        const item = parts.get(spec.local.name);
        assert(item);
        item.reExport = spec.exported.name;
      }
    }
    if (node.type === 'ImportDeclaration') {
      for (const spec of node.specifiers) {
        parts.set(spec.local.name, {
          from: node.source.value,
          imported: spec.imported?.name,
        });
      }
    } else if (node.type === 'VariableDeclaration') {
      for (const part of node.declarations) {
        parts.set(part.id.name, { statement });
      }
    } else if (node.type === 'FunctionDeclaration') {
      parts.set(node.id.name, { statement });
    }
  }
  return { parts, code, used: new Set(), lines: new Map() };
}
const fixtures = {
  'server/cors.js':
    'export const classifyOrigin=req=>req.trusted?"allowed":"denied";',
  'server/util.js':
    'export const readBody=req=>req.body, json=(res,status,data)=>{res.answer=[status,data]}, bodyFailure=()=>false;',
  'server/routes-auto-import.js':
    'export const isTrustedMutation=req=>req.trusted;',
  'server/event-wire.js':
    'export const eventFrame=()=>"", eventWireType=()=>"fixture";',
  'server/telegram-capabilities.js':
    'export const NO_TELEGRAM="disabled", telegramStatusResponse=account=>account.status();',
};
const modules = new Map();
async function include(path, name) {
  if (
    Object.hasOwn(fixtures, path) ||
    path.startsWith('server/routes-telegram-')
  ) {
    return;
  }
  assert.match(path, /^(?:sources|server|web)\/[a-z0-9-]+\.js$/);
  if (!modules.has(path)) {
    modules.set(path, moduleParts(await source(path)));
  }
  const { parts, code, used, lines } = modules.get(path);
  if (used.has(name)) {
    return;
  }
  used.add(name);
  const item = parts.get(name);
  assert(item, `${path} ${name}`);
  if (item.from) {
    assert(item.imported);
    const dependency = posix.join(posix.dirname(path), item.from);
    await include(dependency, item.imported);
    lines.set(
      name,
      `import {${item.imported} as ${name}} from '${item.from}';`
    );
    if (item.reExport) {
      lines.set(`${name}-export`, `export {${name} as ${item.reExport}};`);
    }
  } else {
    const { statement } = item;
    lines.set(statement.start, code.slice(statement.start, statement.end));
    for (const key of names(statement)) {
      if (parts.has(key)) {
        await include(path, key);
      }
    }
  }
}

export async function handlers(install) {
  for (const [path, code] of Object.entries(fixtures)) {
    await install(path, code);
  }
  let url;
  for (const [path] of [...routes, [router]]) {
    const code = await source(path);
    for (const statement of program(code)) {
      if (statement.type === 'ImportDeclaration') {
        const dependency = posix.join('server', statement.source.value);
        for (const spec of statement.specifiers) {
          await include(dependency, spec.imported.name);
        }
      }
    }
    url = await install(path, code);
  }
  for (const [path, { lines }] of modules) {
    const entries = [...lines].sort(
      ([a], [b]) => (Number(a) || 0) - (Number(b) || 0)
    );
    await install(path, entries.map(([, line]) => line).join('\n'));
  }
  const original = await import(url);
  const apply = (...flags) =>
    promisify(execFile)(
      'git',
      [
        'apply',
        '--no-index',
        '-p3',
        ...flags,
        resolve('docs/case-studies/issue-17/meta-routes.patch'),
      ],
      { cwd: new globalThis.URL('../', url) }
    );
  await apply();
  const migrated = await import(`${url}?migrated`);
  await apply('-R');
  assert.equal(
    await readFile(new globalThis.URL(url), 'utf8'),
    await source(router)
  );
  return { original, migrated };
}
