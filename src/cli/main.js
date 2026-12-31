#!/usr/bin/env node
import { classify } from '../receipts.js';
import { runCommand, render } from './execute.js';
const controller = new globalThis.AbortController();
const cancel = () => {
  controller.abort();
  process.stdout.destroy();
};
process.once('SIGINT', cancel);
process.once('SIGTERM', cancel);
// Node reports a broken pipe to the callback and then emits an error.
process.stdout.on('error', () => {
  process.exitCode ||= 1;
});
function emit(text) {
  return new Promise((resolve, reject) => {
    process.stdout.write(`${text}\n`, (error) =>
      error ? reject(error) : resolve()
    );
  });
}
try {
  const result = await runCommand(process.argv.slice(2), {
    signal: controller.signal,
    emit,
  });
  if (!result.streamed) {
    await emit(render(result));
  }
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
