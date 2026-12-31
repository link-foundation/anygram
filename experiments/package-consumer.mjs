// Exercise the actual npm bin shim in an empty consumer, using only the
// committed dependency resolutions and integrity of the freshly packed file.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const run = promisify(execFile);
const cwd = await mkdtemp(join(tmpdir(), 'anygram-consumer-'));
try {
  const pack = await run('npm', [
    'pack',
    '--ignore-scripts',
    '--json',
    '--pack-destination',
    cwd,
  ]);
  const [artifact] = JSON.parse(pack.stdout);
  const { packages, lockfileVersion } = JSON.parse(
    await readFile('package-lock.json', 'utf8')
  );
  const { name, version, bin, dependencies } = packages[''];
  assert.equal(name, '@link-foundation/anygram');
  assert.equal(artifact.name, name);
  assert.equal(artifact.version, version);
  assert.match(artifact.integrity, /^sha512-/);
  const resolved = `file:${artifact.filename}`;
  const manifest = { private: true, dependencies: { [name]: resolved } };
  const production = Object.fromEntries(
    Object.entries(packages).filter(([, entry]) => !entry.dev)
  );
  production[''] = manifest;
  production[`node_modules/${name}`] = {
    version,
    bin,
    dependencies,
    resolved,
    integrity: artifact.integrity,
  };
  await writeFile(join(cwd, 'package.json'), JSON.stringify(manifest));
  await writeFile(
    join(cwd, 'package-lock.json'),
    JSON.stringify({ lockfileVersion, requires: true, packages: production })
  );
  await run(
    'npm',
    ['ci', '--ignore-scripts', '--offline', '--no-audit', '--no-fund'],
    { cwd }
  );
  const binary = join(cwd, 'node_modules', '.bin', 'anygram');
  await run('python3', ['scripts/build-cli.py', '--smoke', binary]);
  const doctor = await run(binary, ['doctor', '--format', 'json'], { cwd });
  const output = JSON.parse(doctor.stdout);
  assert.equal(output.backend, 'native');
  assert.equal(output.node, process.version);
  console.log(name, version, artifact.integrity, output);
} finally {
  await rm(cwd, { recursive: true, force: true });
}
