import { dirname, join } from 'node:path';
import { link, mkdtemp, open, rm } from 'node:fs/promises';

// Publish only the complete file. A hard link fails atomically if another
// process created the destination while the download was in progress.
export async function download(client, { file, output }, signal) {
  const directory = await mkdtemp(join(dirname(output), '.anygram-'));
  const path = join(directory, 'download');
  try {
    const handle = await open(path, 'wx', 0o600);
    let bytes;
    try {
      bytes = await client.downloadTo(
        file,
        (chunk, active) => handle.writeFile(chunk, { signal: active }),
        { signal, maxBytes: 16 * 1024 * 1024 }
      );
      signal.throwIfAborted();
      if ((await handle.stat()).size !== bytes) {
        throw new Error('Incomplete file');
      }
    } finally {
      await handle.close();
    }
    signal.throwIfAborted();
    await link(path, output);
    return { bytes };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
