// Attribute source sites to the reviewed blob, including repeated operations.
import { writeFile } from 'node:fs/promises';
import {
  program,
  repo,
  revision,
  root,
  routes,
  source,
} from './meta-source.mjs';
const out = [`routes 1 ${repo} ${revision}`];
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
for (const [path, sha] of routes) {
  out.push(`module js/src/${path} ${sha}`);
  program(await source(path)).forEach(visit);
}
await writeFile(`${root}/routes.lino`, `${out.join('\n')}\n`);
