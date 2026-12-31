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

const solveModules = [
  [
    'telegram/solve/command',
    'f4ba759a0f3a6490d3a30d602c6f2b4f194fb7141d822915c1d4d432d1bc135b',
    'dd5f6725a80b7d3a2820380a9bbee7b808c22777deb75b5743a14ab8eed289a7',
  ],
  [
    'cli/argument-normalization',
    '120ccf704a9d628000e05cab53db96acde3910df67837b2143b7da2afffb5215',
    '16082371f641e78d7a5f228ee37de2e8dc7307e7cf69ba202adcec1979469aca',
  ],
  [
    'cli/option-suggestions',
    'e81c147e9ba613ee243753f86e07cf4e2c9223850b6e05e15553f5dc99901857',
    'e81c147e9ba613ee243753f86e07cf4e2c9223850b6e05e15553f5dc99901857',
  ],
];

export async function installSolveParser(rev, install, parser) {
  await install(
    'lib/telegram/messages/telegram-command-text',
    `export * from ${JSON.stringify(parser)};`
  );
  await install(
    'lib/runtime/errors/input-diagnostics',
    'export const enhanceArgumentError=e=>e;'
  );
  for (const [path, first, later] of solveModules) {
    await install(
      `lib/${path}`,
      await upstream(rev, path, rev === pinned ? first : later)
    );
  }
}
