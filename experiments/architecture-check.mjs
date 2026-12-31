// Check static runtime dependencies independently of a particular entry point.
import { parse } from 'acorn';
import { readFile, readdir } from 'node:fs/promises';
import { posix } from 'node:path';
import assert from 'node:assert/strict';

const graph = new Map();
const filePaths = await readdir('src', { recursive: true });
for (const name of filePaths.sort()) {
  if (!name.endsWith('.js')) {
    continue;
  }
  const file = name.replaceAll('\\', '/');
  const text = await readFile(`src/${file}`, 'utf8');
  const tree = parse(text, { ecmaVersion: 'latest', sourceType: 'module' });
  const imports = tree.body.filter((n) => n.source).map((n) => n.source.value);
  const local = [];
  for (const dependency of imports) {
    if (dependency.startsWith('.')) {
      const other = posix.join(posix.dirname(file), dependency);
      assert.ok(!other.startsWith('../'), `${file} imports outside src`);
      assert.ok(
        file.startsWith('cli/') || !other.startsWith('cli/'),
        `${file} imports CLI`
      );
      if (other.endsWith('.js')) {
        local.push(other);
      }
    }
    if (dependency === 'node:fs') {
      assert.ok(['journal.js', 'journal-files.js'].includes(file), file);
    }
    if (dependency === 'node:child_process') {
      assert.equal(file, 'cli/web.js');
    }
  }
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
