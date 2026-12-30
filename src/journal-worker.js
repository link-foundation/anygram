import { parentPort } from 'node:worker_threads';
import { transactFile } from './journal.js';

parentPort.on('message', (request) => {
  try {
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
