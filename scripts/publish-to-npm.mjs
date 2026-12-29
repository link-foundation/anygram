#!/usr/bin/env node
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
  console.log(`${manifest.name}@${manifest.version} ${result}`);
}
