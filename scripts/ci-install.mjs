import { spawnSync } from 'node:child_process';

// The original SDK and the native fixture are compatibility oracles.
// Only acknowledge these exact upstream notices; fail on new warnings.
const reasons = new Map([
  ['telegram@2.26.22', 'Archived GramJS API under test alongside Teleproto'],
  ['yaeti@0.0.6', 'Required by the websocket compatibility fixture'],
  [
    'prebuild-install@7.1.3',
    'Required by canvas in the native terminal fixture',
  ],
]);
const prefix = process.argv[2] || '.';
const args = [
  'ci',
  '--engine-strict',
  '--no-audit',
  '--no-fund',
  '--prefix',
  prefix,
];
if (prefix !== 'experiments/terminal-runtime') {
  args.push('--ignore-scripts');
}
// npm.cmd needs a shell on Windows. Only fixed workflow paths are accepted.
if (!/^(\.|experiments\/[a-z-]+)$/.test(prefix)) {
  throw new Error('Invalid fixture directory');
}
const [command, ...params] =
  process.platform === 'win32'
    ? ['cmd.exe', '/d', '/c', 'npm', ...args]
    : ['npm', ...args];
const result = spawnSync(command, params, { encoding: 'utf8' });
if (result.error) {
  throw result.error;
}
console.log(result.stdout);
for (const line of result.stderr.split(/\r?\n/).filter(Boolean)) {
  const pkg = /^npm warn deprecated ([^:]+):/i.exec(line)?.[1];
  if (reasons.has(pkg)) {
    console.log(
      '::notice title=Compatibility dependency::' +
        pkg +
        ' - ' +
        reasons.get(pkg)
    );
  } else {
    console.error(line);
    if (/^npm warn/i.test(line)) {
      process.exitCode = 1;
    }
  }
}
if (result.status !== 0) {
  process.exitCode = 1;
}
