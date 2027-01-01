import { abortable } from '../cancellation.js';
import { checkedBotMethods } from '../bot-checked.js';
import { nextOffset } from '../portable.js';
import { TelegramError } from '../errors.js';
import { encodeRecord } from '../records.js';
import { requireOption } from './options.js';

export async function outputRows(rows, o, signal, check) {
  let count = 0;
  for await (const row of rows) {
    signal.throwIfAborted();
    check?.(row);
    await abortable(o.emit(encodeRecord(row, o.format)), signal);
    signal.throwIfAborted();
    if (++count === o.limit) {
      break;
    }
  }
}

async function poll(client, o, signal, offset) {
  signal.throwIfAborted();
  const api = checkedBotMethods(client.callBotApi.bind(client));
  const params = { limit: o.limit, timeout: 20, ...o.filter };
  if (offset !== undefined) {
    params.offset = offset;
  }
  const rows = await api.getUpdates(params, { signal });
  signal.throwIfAborted();
  if (
    rows.length > o.limit ||
    rows.some(
      (row) =>
        row.update_id < (offset ?? 0) ||
        !Number.isSafeInteger(nextOffset(row.update_id))
    )
  ) {
    throw new TelegramError('Unexpected update batch', {
      type: 'INVALID_RESPONSE',
    });
  }
  if (o.stream) {
    await outputRows(rows, o, signal);
  }
  return rows;
}

export async function listen(client, o, signal) {
  if (o.once) {
    return poll(client, o, signal);
  }
  const { recovery } = client;
  // Reusing a profile for a different bot must never acknowledge its updates
  // using an earlier bot's cursor. Pin the verified identity on first intake.
  await recovery.tx((state) => {
    requireOption(
      state.cliBot === undefined ? !state.offset : state.cliBot === o.identity
    );
    state.cliBot = o.identity;
  });
  try {
    for (let i = 0; i < o.batches; i++) {
      signal.throwIfAborted();
      const offset = await recovery.lead(50000);
      const rows = await poll(client, o, signal, offset);
      // A failed pipe leaves this batch unacknowledged. The next getUpdates
      // may use the new offset only after both output and capture succeed.
      await recovery.capture(rows, { poll: true });
    }
  } finally {
    await recovery.release();
  }
}
