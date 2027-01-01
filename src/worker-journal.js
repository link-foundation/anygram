import { Worker } from 'node:worker_threads';
import { homedir } from 'node:os';
import { resolve, join } from 'node:path';

// Serialize locally to bound the number of cloned drafts and avoid local CAS
// collisions. Other processes use the same generation fence as FileJournal.
let worker;
let tail = Promise.resolve();
function task(request) {
  worker ??= new Worker(
    new globalThis.URL('./journal-worker.js', import.meta.url),
    { execArgv: [] }
  );
  const thread = worker;
  thread.ref();
  return new Promise((resolve, reject) => {
    const finish = () => {
      thread.off('error', failed);
      thread.off('exit', failed);
      thread.off('message', received);
      thread.unref();
    };
    const failed = () => {
      finish();
      worker = undefined;
      reject(new Error('Journal worker failed'));
    };
    const received = ({ result, error }) => {
      finish();
      if (error) {
        reject(
          Object.assign(new Error(`Journal transaction failed (${error})`), {
            code: error,
          })
        );
      } else {
        resolve(result);
      }
    };
    thread.once('error', failed);
    thread.once('exit', failed);
    thread.once('message', received);
    try {
      thread.postMessage(request);
    } catch (error) {
      finish();
      reject(error);
    }
  });
}

function queue(run) {
  const current = tail.then(run);
  tail = current.then(
    () => {},
    () => {}
  );
  return current;
}

// Snapshot verification shares the transaction queue. Read the ordered
// chunks in the worker without cloning the decoded state back to the caller.
export function verifySection(directory, manifest, signal) {
  return queue(async () => {
    signal?.throwIfAborted();
    await task({ directory, manifest });
    signal?.throwIfAborted();
  });
}

export class WorkerJournal {
  constructor(directory = join(homedir(), '.anygram')) {
    this.directory = resolve(directory);
  }
  transaction(key, change, { signal } = {}) {
    const run = async () => {
      const request = { key, directory: this.directory };
      for (let i = 0; i < 64; i++) {
        signal?.throwIfAborted();
        const snapshot = await task(request);
        if (!snapshot) {
          continue;
        }
        const { state, revision } = snapshot;
        signal?.throwIfAborted();
        const result = change(state);
        if (result?.then) {
          throw new TypeError('Journal transactions must be synchronous');
        }
        signal?.throwIfAborted();
        if (await task({ ...request, state, revision })) {
          return result;
        }
      }
      throw new Error('Journal transaction contention limit exceeded');
    };
    return queue(run);
  }
}
