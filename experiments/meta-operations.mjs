// Follow the real table spreads so an orphan table or shadowed route fails.
import assert from 'node:assert/strict';
import { declaration, program, routes, source } from './meta-source.mjs';

export const router = 'server/routes-telegram.js';
const tables = new Map();
const seen = new Set();
const operations = new Map();

function add(verb, name, path, node) {
  const key = `${verb} ${name}`;
  assert.match(name, /^[a-z0-9-]+$/);
  assert(!operations.has(key), key);
  operations.set(key, { verb, name, path, line: node.loc.start.line });
}

function expand(verb, key) {
  const { path, node } = tables.get(key);
  assert(!seen.has(key), key);
  seen.add(key);
  assert.equal(node.type, 'ObjectExpression', key);
  for (const part of node.properties) {
    if (part.type === 'SpreadElement') {
      expand(verb, part.argument.name);
    } else {
      assert(!part.computed);
      add(verb, part.key.name ?? part.key.value, path, part);
    }
  }
}

for (const [path] of [...routes, [router]]) {
  const before = tables.size;
  for (const statement of program(await source(path))) {
    const node = declaration(statement);
    if (node.type === 'VariableDeclaration') {
      for (const { id, init } of node.declarations) {
        if (/(?:^|_)(?:GETS|POSTS)$/.test(id.name)) {
          assert(!tables.has(id.name), id.name);
          tables.set(id.name, { path, node: init });
        }
        if (path === router && id.name === 'dispatch') {
          add('GET', 'status', path, init);
        }
        if (path === router && id.name === 'handleUpload') {
          add('POST', 'upload', path, init);
        }
      }
    }
    const left = node.expression?.left;
    if (left?.object?.name === 'POSTS') {
      add('POST', left.property.value, path, left);
    }
  }
  assert(tables.size > before, path);
}
expand('GET', 'ALL_GETS');
expand('POST', 'POSTS');
expand('POST', 'POLL_POSTS');
assert.deepEqual(seen, new Set(tables.keys()));
export const endpoints = [...operations.values()];
