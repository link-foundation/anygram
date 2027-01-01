import { sameAttachment } from '../account-file.js';
import { requireMatch } from '../account-target.js';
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

const maxBytes = 16 * 1024 * 1024;

export function download(client, { file, output }, signal) {
  return publishPrivate(output, signal, (handle) =>
    client.downloadTo(
      file,
      (chunk, active) => handle.writeFile(chunk, { signal: active }),
      { signal, maxBytes }
    )
  );
}

// Redo the exact peer and access checks if Telegram expires the reference.
export async function downloadMessage(client, output, signal, read) {
  const file = await read();
  const refreshFileReference = async () => {
    const fresh = await read();
    requireMatch(sameAttachment(file, fresh));
    return fresh;
  };
  return publishPrivate(output, signal, async (handle) => {
    let bytes = 0;
    for await (const chunk of client.iterDownload(file, {
      signal,
      maxBytes,
      refreshFileReference,
    })) {
      signal.throwIfAborted();
      requireMatch(
        chunk instanceof Uint8Array &&
          chunk.length > 0 &&
          chunk.length <= maxBytes - bytes
      );
      await handle.writeFile(chunk, { signal });
      bytes += chunk.length;
    }
    requireMatch(
      bytes > 0 && (file.size === undefined || Number(file.size) === bytes)
    );
    return bytes;
  });
}
