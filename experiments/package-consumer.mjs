// Exercise the actual npm bin shim in an empty consumer, using only the
// committed dependency resolutions and integrity of the freshly packed file.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const run = promisify(execFile);
// Published at 1302785ac9ce4f880ac8deefe9af1a87f2b288fa. No runtime dependencies.
const baseline = {
  version: '0.6.1',
  resolved:
    'https://registry.npmjs.org/@link-foundation/anygram/-/anygram-0.6.1.tgz',
  integrity:
    'sha512-PVLYW/tlkXGP625H3rQRGh0KqNJoFBKfIIk43f5G3Ocmh2xsDRLnYZbbtJnt9VCB/H9XYMeVFo+n80r4L+wY4w==',
};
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
  await copyFile('experiments/package-replay.mjs', join(cwd, 'replay.mjs'));
  async function install(step, pkg) {
    const candidate = step === 2;
    const manifest = {
      private: true,
      dependencies: { [name]: candidate ? resolved : baseline.version },
    };
    const production = candidate
      ? Object.fromEntries(
          Object.entries(packages).filter(([, entry]) => !entry.dev)
        )
      : {};
    production[''] = manifest;
    production[`node_modules/${name}`] = pkg;
    await writeFile(join(cwd, 'package.json'), JSON.stringify(manifest));
    await writeFile(
      join(cwd, 'package-lock.json'),
      JSON.stringify({ lockfileVersion, requires: true, packages: production })
    );
    await run(
      'npm',
      [
        'ci',
        '--ignore-scripts',
        step === 1 ? '--prefer-offline' : '--offline',
        '--no-audit',
        '--no-fund',
      ],
      { cwd }
    );
    const args = ['replay.mjs', String(step)];
    await run(process.execPath, [...args, 'node'], { cwd });
    if (process.argv.includes('--all-runtimes')) {
      await run('bun', [...args, 'bun'], { cwd });
      await run(
        'deno',
        [
          'run',
          '--no-config',
          '--node-modules-dir=manual',
          '--cached-only',
          '--allow-sys=uid,homedir',
          '--allow-read',
          '--allow-write',
          '--allow-env',
          ...args,
          'deno',
        ],
        { cwd }
      );
    }
    console.log('Verified install and replay', step, pkg.integrity);
  }
  await install(1, baseline);
  await install(2, {
    version,
    bin,
    dependencies,
    resolved,
    integrity: artifact.integrity,
  });
  const binary = join(cwd, 'node_modules', '.bin', 'anygram');
  await run('python3', ['scripts/build-cli.py', '--smoke', binary]);
  const doctor = await run(binary, ['doctor', '--format', 'json'], { cwd });
  const output = JSON.parse(doctor.stdout);
  assert.equal(output.backend, 'native');
  assert.equal(output.node, process.version);
  // No development SDK is present. A silent native fallback would make
  // this local-only command succeed. Never attempt a live request here.
  await writeFile(
    join(cwd, 'probe.lino'),
    'anygram\n  account probe\n  role bot\n  backend gramio\n',
    { mode: 0o600 }
  );
  await assert.rejects(
    run(binary, ['limits', '--account', 'probe', '--backend', 'gramio'], {
      cwd,
      env: {
        PATH: process.env.PATH,
        ANYGRAM_HOME: cwd,
        ANYGRAM_PROBE_TOKEN: '1:fixture',
      },
    }),
    { code: 1, stdout: '', stderr: '{"error":"request-failed"}\n' }
  );
  console.log(name, version, artifact.integrity, output);
  await install(3, baseline);
} finally {
  await rm(cwd, { recursive: true, force: true });
}
