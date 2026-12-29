#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { captureVersionTree } from './version-lock.mjs';
import { verifyIdentity } from './npm-identity.mjs';
import { root, manifest } from './changesets.mjs';
captureVersionTree(root);
const [major, minor, patch] = execFileSync('npm', ['--version'], {
  encoding: 'utf8',
})
  .trim()
  .split('.')
  .map(Number);
if (
  !(major > 11 || (major === 11 && (minor > 5 || (minor === 5 && patch >= 1))))
) {
  throw new Error('Install npm >=11.5.1 for OIDC trusted publishing.');
}
if (
  !process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN ||
  !process.env.ACTIONS_ID_TOKEN_REQUEST_URL
) {
  throw new Error(
    'Grant id-token: write and configure the npm trusted publisher for link-foundation/anygram, workflow release.yml.'
  );
}

try {
  await verifyIdentity(manifest.name);
  console.log(
    'npm identity verified. Direct publish permission is checked during upload.'
  );
} catch (error) {
  throw new Error(
    'Verify npm access for link-foundation/anygram, Trusted Publisher workflow release.yml and Allowed actions > npm publish. For a new package, bootstrap its first version before enabling OIDC.',
    { cause: error }
  );
}
