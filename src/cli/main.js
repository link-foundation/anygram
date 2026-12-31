#!/usr/bin/env node
import { classify } from '../receipts.js';
import { runCommand, render } from './execute.js';
const controller = new globalThis.AbortController();
const cancel = () => controller.abort();
process.once('SIGINT', cancel);
process.once('SIGTERM', cancel);
try {
  console.log(
    render(
      await runCommand(process.argv.slice(2), { signal: controller.signal })
    )
  );
} catch (error) {
  const exit = controller.signal.aborted
    ? 130
    : error instanceof TypeError
      ? 2
      : error?.code === 429 && classify(error, true) === 'flood'
        ? 4
        : 1;
  console.error(
    JSON.stringify({
      error:
        exit === 2
          ? 'invalid-input'
          : exit === 130
            ? 'cancelled'
            : 'request-failed',
      retryAfter: Number(error?.retryAfter) || undefined,
    })
  );
  process.exitCode = exit;
} finally {
  process.off('SIGINT', cancel);
  process.off('SIGTERM', cancel);
  if (process.stdin.readableFlowing !== null) {
    process.stdin.destroy();
  }
}
