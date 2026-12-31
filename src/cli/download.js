import { dirname, join } from 'node:path';
import { link, mkdtemp, open, rm } from 'node:fs/promises';

// Publish only the complete file. A hard link fails atomically if another
// process created the destination while the write was in progress.
export async function publishPrivate(output, signal, write) {
  signal.throwIfAborted();
  const directory = await mkdtemp(join(dirname(output), '.anygram-'));
  const path = join(directory, 'content');
  try {
    const handle = await open(path, 'wx', 0o600);
    let bytes;
    try {
      bytes = await write(handle);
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

export function download(client, { file, output }, signal) {
  return publishPrivate(output, signal, (handle) =>
    client.downloadTo(
      file,
      (chunk, active) => handle.writeFile(chunk, { signal: active }),
      { signal, maxBytes: 16 * 1024 * 1024 }
    )
  );
}
