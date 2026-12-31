// Check both eager and lazy runtime dependencies, including re-exports.
import { parse } from 'acorn';
import { readFile, readdir } from 'node:fs/promises';
import { posix } from 'node:path';
import assert from 'node:assert/strict';

function specifiers(node) {
  if (node.type === 'ConditionalExpression') {
    return [...specifiers(node.consequent), ...specifiers(node.alternate)];
  }
  assert.ok(
    node.type === 'Literal' && typeof node.value === 'string',
    'Unresolved module specifier'
  );
  return [node.value];
}

function importsOf(text) {
  const tree = parse(text, { ecmaVersion: 'latest', sourceType: 'module' });
  const imports = [];
  function visit(node) {
    if (!node || typeof node !== 'object') {
      return;
    }
    if (
      [
        'ImportDeclaration',
        'ImportExpression',
        'ExportAllDeclaration',
        'ExportNamedDeclaration',
      ].includes(node.type) &&
      node.source
    ) {
      imports.push(...specifiers(node.source));
    }
    if (node.type === 'CallExpression' && node.callee.name === 'require') {
      throw new Error('Unexpected CommonJS dependency');
    }
    for (const child of Object.values(node)) {
      visit(child);
    }
  }
  visit(tree);
  return imports;
}

function check(file, dependency) {
  assert.ok(
    !dependency.includes('\\') &&
      !dependency.startsWith('/') &&
      !dependency.startsWith('file:'),
    file
  );
  if (dependency.startsWith('.')) {
    const other = posix.join(posix.dirname(file), dependency);
    assert.ok(!other.startsWith('../'), `${file} imports outside src`);
    assert.ok(
      file.startsWith('cli/') || !other.startsWith('cli/'),
      `${file} imports CLI`
    );
    if (other.endsWith('.js')) {
      return other;
    }
    assert.ok(other.endsWith('.json'), `Unsupported import in ${file}`);
  }
  if (['node:fs', 'fs'].includes(dependency)) {
    assert.ok(['journal.js', 'journal-files.js'].includes(file), file);
  }
  if (['node:child_process', 'child_process'].includes(dependency)) {
    assert.equal(file, 'cli/web.js');
  }
}

assert.deepEqual(
  importsOf(
    "export * from './a.js'; async function load(){return import(flag?'./b.js':'./c.js')}"
  ),
  ['./a.js', './b.js', './c.js']
);
for (const code of [
  "import('node:fs')",
  "import(flag?'node:url':'child_process')",
  "import('./cli/main.js')",
  "import('../example.js')",
  'import(config.path)',
  "require('fs')",
]) {
  assert.throws(
    () => importsOf(code).forEach((name) => check('library.js', name)),
    code
  );
}

const graph = new Map();
const filePaths = await readdir('src', { recursive: true });
for (const name of filePaths.sort()) {
  if (!name.endsWith('.js')) {
    continue;
  }
  const file = name.replaceAll('\\', '/');
  const text = await readFile(`src/${file}`, 'utf8');
  const imports = importsOf(text);
  const local = imports.map((name) => check(file, name)).filter(Boolean);
  if (file === 'portable.js') {
    assert.deepEqual(imports, []);
  }
  if (!['cli/main.js', 'telegraf-composer.js'].includes(file)) {
    assert.doesNotMatch(text, /\bconsole\s*\./, file);
  }
  graph.set(file, local);
}
assert.ok(graph.has('index.js') && graph.has('portable.js'));
const visited = new Set();
function visit(file, path = []) {
  if (path.includes(file)) {
    assert.fail(
      `Import cycle ${[...path.slice(path.indexOf(file)), file].join(' -> ')}`
    );
  }
  if (visited.has(file)) {
    return;
  }
  visited.add(file);
  for (const dependency of graph.get(file)) {
    visit(dependency, [...path, file]);
  }
}
for (const file of graph.keys()) {
  visit(file);
}
console.log(visited.size, 'JS modules checked');
