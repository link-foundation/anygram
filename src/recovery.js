import { nextOffset, stalePollOffset } from './portable.js';
import { importWork, prepareReply, transfer } from './cutover.js';
import { queueStatus, stageStatus } from './status.js';
import { randomUUID } from 'node:crypto';
import { TelegramError } from './errors.js';
import { pack, unpack } from './journal.js';
import { delivery } from './pacing.js';
import { eventInfo, Work, failure, answers } from './receipts.js';
import { deliver, remind, confirmCallback, settled } from './outbox.js';
import { backfill, coverage, markGap } from './coverage.js';

function advance(progress, key, id) {
  if (id && /^\d+$/.test(id) && BigInt(id) > BigInt(progress[key] ?? 0)) {
    progress[key] = id;
  }
}
function receipt(rows, key) {
  return Object.getOwnPropertyDescriptor(rows, key)?.value;
}
function due(row, now) {
  if (row.until > now) {
    return false;
  }
  for (const item of row.status === 'done' ? row.intents : [row]) {
    if (
      item.status === 'exhausted' &&
      item.reviewAt <= now &&
      !item.rechecked
    ) {
      item.rechecked = true;
      item.status = 'pending';
      item.attempts = 0;
      delete item.reviewAt;
    }
  }
  if (row.status === 'running') {
    return true;
  }
  if (row.status === 'pending') {
    return !(row.due > now);
  }
  if (row.status !== 'done') {
    return false;
  }
  stageStatus(row);
  return (
    row.ack?.due <= now ||
    row.intents.some(
      (item) =>
        ['pending', 'sending', 'uncertain'].includes(item.status) &&
        !(item.due > now)
    )
  );
}
function capture(state, info, update, now, history) {
  const { key, logical, stream, id } = info;
  if (state.rows[key] || state.retired[key]) {
    return;
  }
  const prior = logical && state.identities[logical];
  const duplicate =
    prior && (history || prior.history || info.kind === 'callback_query');
  const row = (state.rows[key] = {
    ...info,
    received: now,
    update: pack(update),
    history,
    status: 'pending',
    attempts: 0,
    intents: [],
    effects: {},
    required: info.command,
  });
  if (logical && !prior) {
    state.identities[logical] = { key, history };
  }
  const progress = (state.chats[stream] ??= {
    chat: info.chat,
    topic: info.topic,
    gaps: [],
  });
  advance(progress, 'seen', id);
  if (duplicate || confirmCallback(state, update, now)) {
    Object.assign(row, {
      status: 'done',
      required: false,
      finished: now,
      disposition: duplicate ? 'duplicate' : 'acknowledgement',
    });
    advance(progress, 'processed', id);
  }
}

export class Recovery {
  constructor(pacing, { backend, handle, send, protocol = 'bot' }) {
    this.pacing = pacing;
    this.journal = pacing.journal;
    this.config = this.journal.config;
    this.owner = randomUUID();
    this.lease = this.config.leaseMs ?? 60000;
    Object.assign(this, { backend, handle, send, protocol });
  }
  tx(change) {
    return this.journal.transaction(
      this.protocol === 'bot' ? 'work' : 'account-work',
      (s, t) => {
        s.rows ??= {};
        s.chats ??= {};
        s.identities ??= {};
        s.retired ??= {};
        s.counts ??= {
          transport: 0,
          server: 0,
          flood: 0,
          deferred: 0,
          verified: 0,
          webhookFailures: 0,
          stalls: 0,
        };
        s.gaps ??= [];
        return change(s, t);
      }
    );
  }
  async capture(batch, { poll = false, history = false } = {}) {
    if (!this.journal.stable) {
      throw new Error(
        'Durable intake requires a credential or durability.account'
      );
    }
    if (!Array.isArray(batch)) {
      throw new TypeError('Expected an update batch');
    }
    const events = batch.map((update) => {
      if (
        this.protocol === 'bot' &&
        (!Number.isSafeInteger(update?.update_id) ||
          (poll && !Number.isSafeInteger(nextOffset(update.update_id))))
      ) {
        throw new TypeError('Invalid Telegram update_id');
      }
      return eventInfo(update);
    });
    return await this.tx((state, now) => {
      if (poll) {
        this.fence(state, now);
        if (batch.length) {
          state.offsetAt = now;
        }
      }
      if (!history) {
        const last = state.intake ?? state.created;
        if (
          (state.connectionFailure !== undefined && now > last) ||
          now - last >= (this.config.gapMs ?? 86400000)
        ) {
          markGap(state, last, now);
        }
        state.intake = now;
        delete state.connectionFailure;
      }
      for (const [index, info] of events.entries()) {
        capture(state, info, batch[index], now, history);
        if (poll) {
          state.offset = Math.max(
            state.offset ?? 0,
            nextOffset(batch[index].update_id)
          );
        }
      }
      return state.offset;
    });
  }
  fence(state, now) {
    if (state.poll?.owner !== this.owner || state.poll.until <= now) {
      throw new TelegramError('Polling ownership lost', {
        type: 'POLLING_CONFLICT',
      });
    }
  }
  lead(ms, initial = 0) {
    return this.tx((s, t) => {
      if (
        !this.writable(s) ||
        (s.poll?.until > t && s.poll.owner !== this.owner)
      ) {
        throw new TelegramError('Another bot instance is polling', {
          type: 'POLLING_CONFLICT',
        });
      }
      s.poll = { owner: this.owner, until: t + ms };
      // Empty polls and webhook deliveries keep intake alive but say
      // nothing about the age of a positive polling cursor.
      if (
        (s.offset ?? initial) > 0 &&
        stalePollOffset(t - (s.offsetAt ?? s.created))
      ) {
        s.offset = 0;
        delete s.offsetAt;
      }
      return s.offset;
    });
  }
  release() {
    return this.tx((s) => {
      if (s.poll?.owner === this.owner) {
        delete s.poll;
      }
    });
  }
  owned(work, change) {
    return this.tx((state, now) => {
      const row = receipt(state.rows, work.row.key);
      if (row?.lease !== work.lease || row.until <= now) {
        throw new TelegramError('Lost handler lease', { type: 'LEASE_LOST' });
      }
      return change(row, now, state);
    });
  }
  async receive(update, options = {}) {
    await this.capture([update]);
    const { key, stream } = eventInfo(update);
    if (options.nested || this.config.captureOnly) {
      return this.run(key, options);
    }
    this.streams ??= new Map();
    const pending = this.streams.get(stream) ?? Promise.resolve();
    const task = pending.then(() => this.run(key, options));
    const tail = task.catch(() => {});
    this.streams.set(stream, tail);
    try {
      return await task;
    } finally {
      if (this.streams.get(stream) === tail) {
        this.streams.delete(stream);
      }
    }
  }
  importWork(snapshot, options = {}) {
    return importWork(this, snapshot, options, capture);
  }
  transfer(from, to) {
    return this.tx((s) => transfer(s, from, to));
  }
  writable(s) {
    return (s.writer ?? 'anygram') === (this.config.consumer ?? 'anygram');
  }
  async importReceipt(
    update,
    { result, replies = [], required = true, history = false }
  ) {
    if (this.protocol !== 'bot' || !Number.isSafeInteger(update?.update_id)) {
      throw new Error('Expected original Bot API update');
    }
    const info = eventInfo(update);
    const intents = replies.map(({ method, params, value }, index) =>
      prepareReply(this, { method, params, value }, index, info)
    );
    return await this.tx((state, now) => {
      if (state.rows[info.key] || state.retired[info.key]) {
        return false;
      }
      capture(state, info, update, now, history);
      if (state.rows[info.key].disposition === 'duplicate') {
        return false;
      }
      const row = state.rows[info.key];
      Object.assign(row, {
        status: 'done',
        finished: now,
        required,
        result: pack(result),
        intents,
        disposition:
          required && !intents.some((i) => answers(row, i))
            ? 'missing-reply'
            : 'imported',
      });
      advance(state.chats[row.stream], 'processed', row.id);
      return true;
    });
  }
  async updateStatus(key, request) {
    const queued = await this.tx((s) =>
      queueStatus(receipt(s.rows, key), request)
    );
    if (queued && !request.defer) {
      await this.run(key);
    }
    return queued;
  }
  async markRead(key) {
    const row = await this.tx((s) => receipt(s.rows, key));
    if (
      !row?.id ||
      row.status !== 'done' ||
      (await this.config.authorizeRead?.(unpack(row.update))) !== true
    ) {
      throw new Error('Read marking not authorized');
    }
    if (!row.business) {
      throw new Error('Business connection required for Bot API read marking');
    }
    const result = await this.send('readBusinessMessage', {
      business_connection_id: row.business,
      chat_id: row.chat,
      message_id: Number(row.id),
    });
    if (result === true) {
      await this.tx((s) => {
        receipt(s.rows, key).markedRead = true;
      });
    }
    return result;
  }
  claim(key, nested) {
    const lease = randomUUID();
    return this.tx((s, t) => {
      const row = receipt(s.rows, key);
      if (!this.writable(s) || !row || !due(row, t)) {
        return;
      }
      if (
        !nested &&
        Object.values(s.rows).some(
          (other) => other.stream === row.stream && other.until > t
        )
      ) {
        return;
      }
      row.lease = lease;
      row.until = t + this.lease;
      if (row.status !== 'done') {
        if (row.attempts >= (this.config.maxAttempts ?? 6)) {
          row.status = 'exhausted';
          delete row.lease;
          delete row.until;
          return;
        }
        row.status = 'running';
        row.attempts++;
        row.route ??= this.backend();
        if (row.route !== this.backend()) {
          row.status = 'backend-changed';
          delete row.lease;
          delete row.until;
          return;
        }
      }
      return row;
    });
  }
  async run(key, { nested = false, context, signal } = {}) {
    if (this.config.captureOnly) {
      return;
    }
    signal?.throwIfAborted();
    const row = await this.claim(String(key), nested);
    if (!row) {
      return;
    }
    const work = new Work(this, row, row.lease);
    work.signal = signal;
    const timer = globalThis.setInterval(
      () => {
        Promise.resolve()
          .then(() =>
            this.owned(work, (r, t) => {
              r.until = t + this.lease;
            })
          )
          .catch(() => globalThis.clearInterval(timer));
      },
      Math.max(1, this.lease / 3)
    );
    timer.unref?.();
    try {
      if (row.status === 'running') {
        await this.process(work, context);
      }
      await remind(this, work);
      const items = await this.owned(work, (r) => r.intents);
      for (const item of items) {
        if (item.status === 'accepted') {
          continue;
        }
        await this.deliver(work, item).catch((error) => {
          if (!error.deliveryFailure) {
            throw error;
          }
        });
        const accepted = await this.owned(
          work,
          (r) => r.intents.find((i) => i.id === item.id).status === 'accepted'
        );
        if (!accepted && !item.optional) {
          break;
        }
      }
      return work.returned;
    } finally {
      globalThis.clearInterval(timer);
      const report = await this.owned(work, (r, t, s) => {
        if (r.status === 'done') {
          advance(s.chats[r.stream], 'processed', r.id);
        }
        delete r.until;
        delete r.lease;
        if (this.config.trace) {
          return diagnostics(r);
        }
      });
      if (report?.length) {
        this.config.trace(report);
      }
    }
  }
  async process(work, context) {
    const update = unpack(work.row.update);
    try {
      const policy = await this.config.replyPolicy?.(update, work);
      if (typeof policy === 'boolean') {
        work.requireReply(policy);
      } else if (policy) {
        work.disposition(policy);
      }
      if (!work.outcome) {
        work.returned = await delivery.run(work, () =>
          this.handle(update, work, context)
        );
      }
    } catch (error) {
      await this.owned(work, (r, t, s) => {
        failure(
          r,
          work.signal?.aborted ? { type: 'SHUTDOWN' } : error,
          t,
          this.config
        );
        if (error?.type === 'UNSAFE_EFFECT') {
          r.status = 'uncertain';
        }
        if (error?.deliveryFailure || error?.cause?.deliveryFailure) {
          r.status = 'done';
          r.finished = t;
          r.disposition =
            r.required && !r.intents.some((i) => answers(r, i))
              ? 'missing-reply'
              : 'delivery-failed';
        }
        if (Object.hasOwn(s.counts, r.reason)) {
          s.counts[r.reason]++;
        }
      });
      if (!work.caught) {
        throw error;
      }
      return;
    }
    await work.commit();
  }
  deliver(work, item, send) {
    return deliver(this, work, item, send);
  }
  async reconcile({ signal } = {}) {
    const keys = await this.tx((s, t) => {
      if (!this.writable(s) || this.config.captureOnly) {
        return [];
      }
      const pending = new Map();
      for (const row of Object.values(s.rows)) {
        if (
          settled(row) &&
          !row.lease &&
          row.finished < t - (this.config.retentionMs ?? 30 * 86400000)
        ) {
          s.retired[row.key] = row.fingerprint ?? true;
          delete s.rows[row.key];
          continue;
        }
        if (!due(row, t)) {
          continue;
        }
        if (!pending.has(row.stream)) {
          pending.set(row.stream, []);
        }
        pending.get(row.stream).push(row.key);
      }
      return [...pending.values()];
    });
    const failures = [];
    const drain = async () => {
      while (keys.length) {
        const stream = keys.shift();
        for (const key of stream) {
          signal?.throwIfAborted();
          try {
            await this.run(key, { signal });
          } catch (error) {
            failures.push(error);
          }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(keys.length, 8) }, drain));
    if (failures.length) {
      throw failures[0];
    }
  }
  start() {
    if (this.timer || this.config.captureOnly) {
      return;
    }
    this.timer = globalThis.setInterval(
      () => this.wake(),
      this.config.intervalMs ?? 5000
    );
    this.timer.unref?.();
    return this.wake();
  }
  wake() {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    const scan = async () => {
      do {
        this.again = false;
        await this.reconcile();
      } while (this.again);
    };
    this.running = scan()
      .catch((error) => {
        this.config.alert?.('reconciliation-failed');
        throw error;
      })
      .finally(() => {
        this.running = undefined;
      });
    this.running.catch(() => {});
    return this.running;
  }
  stop() {
    globalThis.clearInterval(this.timer);
    this.timer = undefined;
    this.again = false;
  }
  failure(reason) {
    this.config.alert?.(reason);
    return this.tx((s, t) => {
      s.connectionFailure = t;
      if (reason === 'stalls') {
        s.counts.transport++;
      }
      if (reason === 'conflict') {
        s.counts.conflicts = (s.counts.conflicts ?? 0) + 1;
      }
      if (Object.hasOwn(s.counts, reason)) {
        s.counts[reason]++;
      }
    });
  }
  gap(from, to, options = {}) {
    if (from < 0) {
      throw new RangeError('Invalid coverage interval');
    }
    return this.tx((s) => markGap(s, from, to, options));
  }
  backfill(options) {
    return backfill(this, options);
  }
  replay(key, { duplicateRisk = false } = {}) {
    return this.tx((s) => {
      const row = receipt(s.rows, key);
      if (!row || row.lease) {
        throw new Error('Unavailable receipt');
      }
      const items = row.status === 'done' ? row.intents : [row];
      for (const item of items) {
        if (
          item.status === 'exhausted' ||
          (duplicateRisk && item !== row && item.status === 'uncertain')
        ) {
          item.status = 'pending';
          if (!item.retryAfter) {
            item.due = 0;
          }
          item.attempts = 0;
        }
      }
    });
  }
  async health() {
    const limits = await this.pacing.health();
    return this.tx((s, t) => {
      const rows = Object.values(s.rows);
      const pending = rows.filter((r) => !settled(r));
      const age = t - (s.intake ?? s.created);
      return {
        limits,
        writer: s.writer ?? 'anygram',
        offset: s.offset,
        offsetAt: s.offsetAt,
        lastIntake: s.intake,
        connectionFailure: s.connectionFailure,
        stalled: !!s.poll && s.poll.until <= t,
        retentionAlert: age >= 20 * 3600000,
        counts: s.counts,
        gaps: s.gaps.map(({ key, from, to, status, scope }) => ({
          key,
          from,
          to,
          status,
          scope,
        })),
        chats: Object.entries(s.chats).map(([key, chat]) => ({
          key,
          seen: chat.seen,
          processed: chat.processed,
          holes: pending
            .filter((r) => r.stream === key && r.id)
            .map((r) => r.id),
          ...coverage(s, chat),
        })),
        pending: pending.length,
        oldestPending: pending.length
          ? pending.reduce((old, r) => Math.min(old, r.received), Infinity)
          : undefined,
        receipts: rows.map((r) => ({
          key: r.key,
          stream: r.stream,
          status: r.status,
          attempts: r.attempts,
          disposition: r.disposition,
          card: r.card && {
            target: r.card.target,
            revision: r.card.revision,
            applied: r.card.applied,
            closed: r.card.closed,
          },
          required: r.required,
          processed: r.status === 'done',
          accepted: r.intents.some((i) => i.status === 'accepted'),
          replied: r.intents.some(
            (i) =>
              i.status === 'accepted' &&
              i.receipt?.kind === 'message' &&
              (i.final || answers(r, i))
          ),
          diagnostics: diagnostics(r),
          markedRead: r.markedRead,
          acknowledgement: r.ack?.status,
          reason: r.reason,
          due: r.due,
          reviewAt: r.reviewAt,
          retryAfter: r.retryAfter,
          intents: r.intents.map((i) => ({
            id: i.id,
            status: i.status,
            reason: i.reason,
            due: i.due,
            reviewAt: i.reviewAt,
            retryAfter: i.retryAfter,
            attempts: i.attempts,
            required: !i.optional,
            receipt: i.receipt,
          })),
        })),
      };
    });
  }
}

export function recovery(pacing, options) {
  if (pacing.journal) {
    return new Recovery(pacing, options);
  }
}

export function accountRecovery(
  client,
  pacing,
  backend,
  handler,
  protocol = 'mtproto'
) {
  return recovery(pacing, {
    protocol,
    backend,
    handle:
      handler ??
      ((update, work) => {
        const run = pacing.journal.config.onUpdate;
        if (!run) {
          return work.disposition('unsupported');
        }
        return run(update, work);
      }),
    send: async (method, params, options) => {
      if (protocol === 'bot') {
        return client.callBotApi(method, params, options);
      }
      if (params.operationArgs) {
        return client.execute(method, ...params.operationArgs);
      }
      if (protocol === 'tdlib') {
        return client.callTdlib(method, params, options);
      }
      if (!client.callWithReceipt) {
        return client.call(method, params, options);
      }
      const { value, ...receipt } = await client.callWithReceipt(
        method,
        params,
        options
      );
      return { ...value, receipt };
    },
  });
}

function diagnostics(row) {
  return [row, ...row.intents]
    .filter((i) => i.reason || i.status === 'uncertain')
    .map((i) => ({
      stage: i === row ? 'handler' : 'delivery',
      scope: row.stream,
      operation:
        i === row
          ? 'handleUpdate'
          : /^[a-zA-Z.]{1,80}$/.test(i.method)
            ? i.method
            : 'other',
      attempt: i.attempts,
      retryable: i.status === 'pending' || i.reviewAt !== undefined,
      certainty: ['sending', 'uncertain'].includes(i.status)
        ? 'unknown'
        : i.status === 'accepted'
          ? 'accepted'
          : 'not-confirmed',
      receipt: i === row ? row.key : i.id,
      reason: i.reason ?? 'unverified',
    }));
}
