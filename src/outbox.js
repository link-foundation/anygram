import { tdConfirmation } from './evidence.js';
import { statusEvidence, recordStatus, compactRetry } from './status.js';
import { TelegramError } from './errors.js';
import { beforeSend } from './pacing.js';
import { pack, unpack } from './journal.js';
import { evidence, failure, lookupOutcome } from './receipts.js';

export function settled(row) {
  return (
    row.status === 'done' &&
    row.disposition !== 'missing-reply' &&
    (!row.required ||
      row.intents.some((i) => !i.optional && i.receipt?.kind === 'message')) &&
    (!row.ack || row.ack.status === 'acknowledged') &&
    row.intents.every(
      (item) =>
        item.status === 'accepted' ||
        (item.optional &&
          ['revoked', 'expired', 'rejected', 'exhausted', 'cancelled'].includes(
            item.status
          ))
    )
  );
}

export function confirmCallback(state, update, now) {
  const query = update.callback_query;
  if (!query?.data?.startsWith('ack:')) {
    return false;
  }
  const row = Object.values(state.rows).find(
    (r) => r.ack?.token === query.data
  );
  if (!row || row.ack.status !== 'waiting') {
    return false;
  }
  const sent = row.intents.some(
    (i) =>
      (i.id === row.ack.id || i.reminder) &&
      i.receipt?.ids.includes(String(query.message?.message_id))
  );
  if (
    !sent ||
    !sameCallbackScope(query.message, row) ||
    String(query.from?.id) !== row.sender ||
    String(query.message?.chat?.id) !== row.chat
  ) {
    return false;
  }
  row.ack.status = 'acknowledged';
  row.ack.at = now;
  delete row.ack.due;
  return true;
}

export async function remind(runtime, work) {
  const escalated = await runtime.owned(work, (row, now) => {
    const ack = row.ack;
    if (!ack || ack.status !== 'waiting' || !(ack.due <= now)) {
      return;
    }
    delete ack.due;
    if (!ack.reminders) {
      ack.status = 'escalated';
      return true;
    }
    const source = row.intents.find((i) => i.id === ack.id);
    const {
      chat_id,
      business_connection_id,
      message_thread_id,
      direct_messages_topic_id,
    } = unpack(source.payload);
    row.intents.push({
      method: 'sendMessage',
      payload: pack({
        chat_id,
        business_connection_id,
        message_thread_id,
        direct_messages_topic_id,
        text: 'Please acknowledge receipt.',
        reply_parameters: { message_id: Number(source.receipt.ids[0]) },
        reply_markup: {
          inline_keyboard: [
            [{ text: 'Acknowledge', callback_data: ack.token }],
          ],
        },
      }),
      id: `reminder-${ack.reminders--}`,
      reminder: true,
      backend: source.backend,
      status: 'pending',
      attempts: 0,
    });
  });
  if (escalated) {
    runtime.config.alert?.('acknowledgement-missing', work.key);
  }
}

function save(runtime, work, item, change) {
  return runtime.owned(work, (r, t, s) =>
    change(
      r.intents.find((i) => i.id === item.id),
      t,
      r,
      s.counts
    )
  );
}
async function accept(runtime, work, item, value) {
  const receipt = evidence(
    item.method,
    value,
    statusEvidence(item, work.row),
    runtime.protocol,
    runtime.journal.sender,
    work.row
  );
  await save(runtime, work, item, (i, t, r, counts) => {
    i.status = receipt ? 'accepted' : 'uncertain';
    i.receipt = receipt;
    if (receipt || !i.response?.sending_state) {
      i.response = pack(value);
    }
    if (receipt) {
      recordStatus(r, i, t);
      delete i.reason;
      if (receipt.kind === 'message') {
        counts.verified++;
      }
      if (r.ack?.status === 'waiting' && (i.id === r.ack.id || i.reminder)) {
        r.ack.due = t + r.ack.interval;
      }
    } else {
      counts.deferred++;
    }
  });
  return value;
}

export async function deliver(runtime, work, item, send) {
  const { config } = runtime;
  const params = unpack(item.payload);
  if (item.backend !== runtime.backend()) {
    await save(runtime, work, item, (i) => {
      i.status = 'backend-changed';
    });
    return;
  }
  if (['sending', 'uncertain'].includes(item.status)) {
    const result = await config.reconcileWrite?.({
      key: work.key,
      id: item.id,
      method: item.method,
      params,
      previous: unpack(item.response),
    });
    const outcome = lookupOutcome(result, true);
    if (outcome === 'confirmed') {
      const confirmed =
        runtime.protocol === 'tdlib'
          ? tdConfirmation(unpack(item.response), result.value)
          : result.value;
      if (confirmed !== undefined) {
        return accept(runtime, work, item, confirmed);
      }
    }
    if (outcome !== 'absent' && mustHold(work, item, result)) {
      await save(runtime, work, item, (i, t) => {
        i.status = 'uncertain';
        i.due = t + 60000;
      });
      return;
    }
  } else if (item.status !== 'pending') {
    return;
  }
  return dispatch(runtime, work, item, params, send);
}
async function authorize(runtime, work, item) {
  let permitted;
  try {
    permitted = await runtime.config.authorizeDelivery(
      unpack(work.row.update),
      item.method
    );
  } catch (error) {
    throw new TelegramError('Delivery policy unavailable', {
      type: 'DELIVERY_POLICY',
      cause: error,
    });
  }
  if (permitted !== true) {
    throw new TelegramError('Delivery revoked', { type: 'DELIVERY_POLICY' });
  }
}
function policyFailure(runtime, work, item, error) {
  return save(runtime, work, item, (i, t) => {
    if (error.cause) {
      failure(i, error.cause, t, runtime.config);
    } else {
      i.status = 'revoked';
      i.reason = 'authorization';
    }
  });
}
async function dispatch(runtime, work, item, params, send) {
  const { config } = runtime;
  const ready = await save(runtime, work, item, (i, t, r) => {
    if (i.revision && i.revision < r.card.revision) {
      i.status = 'cancelled';
      return false;
    }
    if (i.deadline !== undefined && i.deadline <= t) {
      i.status = 'expired';
      return false;
    }
    if (i.reminder && r.ack.status === 'acknowledged') {
      i.status = 'cancelled';
      i.optional = true;
      return false;
    }
    if (i.attempts >= (config.maxAttempts ?? 6)) {
      i.status = 'exhausted';
      return false;
    }
    if (i.due > t) {
      return false;
    }
    i.attempts++;
    i.status = 'sending';
    return true;
  });
  if (!ready) {
    return;
  }
  let value;
  try {
    const guard = async () => {
      // Membership reads inside the policy must not recursively check themselves.
      if (config.authorizeDelivery) {
        await beforeSend.run(
          () => {},
          () => authorize(runtime, work, item)
        );
      }
      await save(runtime, work, item, (i, t, r) => {
        if (i.deadline <= t || (i.revision && i.revision < r.card.revision)) {
          throw Object.assign(new Error('Delivery deadline expired'), {
            expired: true,
          });
        }
      });
    };
    guard.deadline = item.deadline;
    value = await beforeSend.run(guard, () =>
      send
        ? send(params)
        : runtime.send(item.method, params, {
            signal: work.signal,
            priority: 'reply',
          })
    );
  } catch (error) {
    if (error.type === 'DELIVERY_POLICY') {
      return policyFailure(runtime, work, item, error);
    }
    if (
      item.revision &&
      Number(TelegramError.from(error).code) === 400 &&
      /message is not modified|MESSAGE_NOT_MODIFIED/i.test(
        TelegramError.from(error).message
      )
    ) {
      // Telegram rejected the edit. Reuse only a previously verified identical message.
      const previous = work.row.card.last;
      return accept(runtime, work, item, unpack(previous));
    }
    await save(runtime, work, item, (i, t, r, counts) => {
      if (compactRetry(i, error)) {
        return;
      }
      if (error?.expired || error?.cause?.expired) {
        i.status = 'expired';
      } else {
        failure(i, error, t, config, true);
      }
      counts.deferred++;
      if (Object.hasOwn(counts, i.reason)) {
        counts[i.reason]++;
      }
    });
    throw Object.assign(
      error instanceof Error
        ? error
        : new Error('Delivery failed', { cause: error }),
      { deliveryFailure: true }
    );
  }
  return accept(runtime, work, item, value);
}

function sameCallbackScope(message, row) {
  const topic =
    message?.message_thread_id ?? message?.direct_messages_topic?.topic_id;
  return (
    String(topic) === String(row.topic) &&
    message?.business_connection_id === row.business
  );
}

function mustHold(work, item, result) {
  return (
    result !== undefined ||
    work.row.card ||
    item.response !== undefined ||
    work.runtime.config.duplicateRisk !== 'retry'
  );
}
