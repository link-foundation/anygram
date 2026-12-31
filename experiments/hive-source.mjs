// Import only reviewed, digest-pinned application files in isolated directories.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

export const pinned = '0076dd113f08b9036d262848cfa8843a9ef8ba85';
export const observed = '4e2ddd3fef757dbe281d74b8471dd267468d5afe';
export async function upstream(rev, path, digest, base = 'lib') {
  const url = `https://raw.githubusercontent.com/link-assistant/hive-mind/${rev}/src/${base}/${path}.mjs`;
  const response = await globalThis.fetch(url);
  assert.equal(response.status, 200, path);
  const bytes = new Uint8Array(await response.arrayBuffer());
  assert.equal(createHash('sha256').update(bytes).digest('hex'), digest, path);
  return bytes;
}

export async function workspace(run) {
  const root = await mkdtemp(join(tmpdir(), 'anygram-hive-'));
  async function install(path, content) {
    const file = join(root, `${path}.mjs`);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content, { flag: 'wx' });
    return pathToFileURL(file).href;
  }
  try {
    const parser = await install(
      'telegram/messages/telegram-command-text',
      await upstream(
        pinned,
        'telegram/messages/telegram-command-text',
        '452c90ca58569321ef173582128398ae5c09068b71f34f5811e4b93d3e8b3564'
      )
    );
    await run(install, parser, root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
