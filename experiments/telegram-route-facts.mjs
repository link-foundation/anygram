// Attribute source sites to the reviewed blob, including repeated operations.
import { parse } from 'acorn';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);
const root = 'docs/case-studies/issue-17';
const modules = await readFile(`${root}/applications.lino`, 'utf8');
const repo = 'link-foundation/meta-sovereign';
const cache = JSON.parse(
  await readFile(
    'docs/case-studies/issue-1/data/meta-telegram-source.json',
    'utf8'
  )
);
const routes = modules.split(`application ${repo} `)[1].split('\n');
const revision = routes.shift().split(' ')[0];
const out = [`routes 1 ${repo} ${revision}`];
async function content(sha) {
  const saved = cache.files.find((f) => f.sha === sha);
  if (saved) {
    return saved.content;
  }
  const result = await run('gh', [
    'api',
    '--cache',
    '1h',
    `repos/${repo}/git/blobs/${sha}`,
  ]);
  const bytes = Buffer.from(JSON.parse(result.stdout).content, 'base64');
  if (
    createHash('sha1')
      .update(`blob ${bytes.length}\0`)
      .update(bytes)
      .digest('hex') !== sha
  ) {
    throw new Error('Unexpected blob');
  }
  return bytes.toString();
}
function recordCall(node, record) {
  const { callee } = node;
  if (callee.type === 'MemberExpression') {
    record(
      callee.computed ? 'dynamic' : 'call',
      callee.property.name ?? callee.property.value ?? 'unknown'
    );
  } else if (callee.name) {
    const method = node.arguments.find(
      (x) =>
        x.type === 'Literal' &&
        typeof x.value === 'string' &&
        /^[a-zA-Z]+$/.test(x.value)
    );
    record('helper', method ? `${callee.name} ${method.value}` : callee.name);
  }
}
function visit(node) {
  if (!node || typeof node !== 'object') {
    return;
  }
  const name = node.key?.name ?? node.key?.value;
  const record = (kind, label) => {
    const { line, column } = node.loc.start;
    out.push(
      `  site ${line} ${column + 1} ${kind} ${JSON.stringify(label)} unverified`
    );
  };
  if (
    node.type === 'Property' &&
    typeof name === 'string' &&
    /Function/.test(node.value.type)
  ) {
    record('handler', name);
  }
  if (
    [
      'ConditionalExpression',
      'IfStatement',
      'SwitchCase',
      'CatchClause',
      'ThrowStatement',
      'LogicalExpression',
    ].includes(node.type)
  ) {
    record('branch', node.type);
  }
  if (node.type === 'CallExpression') {
    recordCall(node, record);
  }
  for (const child of Object.values(node)) {
    if (Array.isArray(child)) {
      child.forEach(visit);
    } else if (child?.type) {
      visit(child);
    }
  }
}
for (const line of routes) {
  const match = /module "(js\/src\/server\/routes-telegram-[^"]+)" (\w+)/.exec(
    line
  );
  if (!match) {
    continue;
  }
  const [, path, sha] = match;
  out.push(`module ${path} ${sha}`);
  const source = await content(sha);
  visit(
    parse(source, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      locations: true,
    })
  );
}
await writeFile(`${root}/routes.lino`, `${out.join('\n')}\n`);
