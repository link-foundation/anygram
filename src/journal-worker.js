import { parentPort } from 'node:worker_threads';
import { loadState } from './journal-files.js';
import { transactFile } from './journal.js';

parentPort.on('message', (request) => {
  try {
    if (request.manifest) {
      loadState(request.directory, Buffer.from(request.manifest));
      parentPort.postMessage({ result: true });
      return;
    }
    parentPort.postMessage({ result: transactFile(request) });
  } catch (error) {
    // JSON parser and system errors may contain private paths or message text.
    const code = error.code;
    parentPort.postMessage({
      error:
        code ?? (error instanceof SyntaxError ? 'CORRUPT' : 'JOURNAL_ERROR'),
    });
  }
});
