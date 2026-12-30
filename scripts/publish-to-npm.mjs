#!/usr/bin/env node
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { manifest, root } from './changesets.mjs';
import { checkNpmTarballSize } from './check-npm-tarball-size.mjs';
import { retryRead } from './github-api.mjs';
import {
  isPackageVersionPublished,
  DEFAULT_NPM_REGISTRY_URL,
} from './npm-registry.mjs';

export async function publish({ exists, upload, wait = sleep }) {
  if (await retryRead(exists)) {
    return 'already published';
  }
  let failure;
  try {
    await upload();
  } catch (error) {
    failure = error;
  }
  // A lost response can follow a successful upload. Check the registry
  // before letting a rerun issue another non-idempotent request.
  for (let i = 0; i < 5; i++) {
    if (await retryRead(exists)) {
      return 'published';
    }
    await wait(2000 * (i + 1));
  }
  throw failure || new Error('npm did not confirm the uploaded version');
}

// Check what a fresh consumer receives, including npm's signature and
// attestation verification. Never run hooks from the installed package.
export function verifyPublicInstall(pack, run = execFileSync) {
  const directory = mkdtempSync(join(tmpdir(), 'anygram-public-'));
  const options = { cwd: directory, stdio: 'inherit' };
  const registry = ['--registry', DEFAULT_NPM_REGISTRY_URL];
  try {
    writeFileSync(join(directory, 'package.json'), '{"private":true}');
    run(
      'npm',
      [
        'install',
        '--ignore-scripts',
        '--legacy-peer-deps',
        '--no-audit',
        '--no-fund',
        ...registry,
        `${pack.name}@${pack.version}`,
      ],
      options
    );
    const lock = JSON.parse(
      readFileSync(join(directory, 'package-lock.json'), 'utf8')
    );
    const installed = lock.packages[`node_modules/${pack.name}`];
    if (
      installed?.integrity !== pack.integrity ||
      installed.version !== pack.version
    ) {
      throw new Error('Published npm install mismatch');
    }
    run('npm', ['audit', 'signatures', ...registry], options);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const registryUrl = DEFAULT_NPM_REGISTRY_URL;
  const [pack] = checkNpmTarballSize({ cwd: root });
  if (
    pack.name !== manifest.name ||
    pack.version !== manifest.version ||
    !/^sha512-[A-Za-z0-9+/]{86}==$/.test(pack.integrity)
  ) {
    throw new Error('Missing or inconsistent npm pack identity');
  }
  const result = await publish({
    exists: () =>
      isPackageVersionPublished(manifest.name, manifest.version, {
        registryUrl,
        integrity: pack.integrity,
        requireProvenance: true,
      }),
    upload: () =>
      execFileSync(
        'npm',
        [
          'publish',
          '--registry',
          registryUrl,
          '--access',
          'public',
          '--provenance',
          '--ignore-scripts',
        ],
        { cwd: root, stdio: 'inherit' }
      ),
  }).catch((error) => {
    console.error(
      'Check npm Trusted Publisher settings for link-foundation/anygram, workflow release.yml. Rerun failed jobs after correcting access.'
    );
    throw error;
  });
  verifyPublicInstall(pack);
  console.log(`${manifest.name}@${manifest.version} ${result}`);
}
