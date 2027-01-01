import { inWindow, retryMilliseconds } from './portable.js';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { TelegramError, waitSeconds } from './errors.js';
import { createRequestScope } from './http.js';
import { digest } from './journal.js';
import { taskContext } from './task-context.js';

const active = taskContext();
export const delivery = taskContext();
export const beforeSend = taskContext();
export const outgoing = (method) =>
  /^(?:messages\.)?(?:send(?!ChatAction|MessageDraft|Typing)|editMessage|copyMessage|forwardMessage)/i.test(
    method
  );

function destination(params) {
  const peer =
    params.chat_id ??
    params.to_peer ??
    params.peer ??
    params.channel ??
    params.user_id;
  if (!peer || typeof peer !== 'object') {
    return peer;
  }
  for (const field of [
    'channel_id',
    'channelId',
    'chat_id',
    'chatId',
    'user_id',
    'userId',
    'id',
  ]) {
    if (peer[field] !== undefined) {
      return `${field.replace(/_.?|[A-Z]/g, '')}:${peer[field]}`;
    }
  }
}
function weight(params) {
  const batch =
    params.media ??
    params.input_message_contents ??
    params.multi_media ??
    params.multiMedia ??
    params.message_ids ??
    params.id;
  return Array.isArray(batch) ? Math.max(1, batch.length) : 1;
}
function describe(method, params, options) {
  const peer = destination(params);
  const write = outgoing(method);
  const cost = write ? weight(params) : 1;
  const group =
    /^(?:-|chat|channel)/.test(peer) || params.chat_type === 'group';
  const priority =
    options?.priority === 'reply' ||
    !!delivery.current() ||
    !!params.reply_parameters;
  const target = peer === undefined ? '' : digest(peer);
  return {
    write,
    method,
    topic:
      params.message_thread_id ??
      params.direct_messages_topic_id ??
      params.reply_to?.top_msg_id,
    paid: params.allow_paid_broadcast === true,
    priority,
    cost,
    group,
    target,
    key: digest(`${method}/${target}`),
  };
}

function model(state, key, now) {
  const scope = (state.scopes[key] ??= {
    samples: [],
    peak: 0,
    penalty: 0,
    until: 0,
  });
  scope.samples = scope.samples.filter(([t]) => inWindow(t, now, 60000));
  if (now - scope.measured > 3600000) {
    scope.penalty = 0;
  }
  return scope;
}
function windowEnd(scope, now, window, limit, cost) {
  let available = limit - cost;
  for (let i = scope.samples.length - 1; i >= 0; i--) {
    const [t, n] = scope.samples[i];
    if (!inWindow(t, now, window)) {
      break;
    }
    available -= n;
    if (available < 0) {
      return t + window;
    }
  }
  return 0;
}
function totals(scope, now, windowMs) {
  let requests = 0,
    messages = 0;
  for (const [t, cost] of scope.samples) {
    if (inWindow(t, now, windowMs)) {
      requests++;
      messages += cost;
    }
  }
  return { windowMs, requests, messages };
}
function record(scope, now, cost) {
  scope.samples.push([now, cost]);
  scope.peak = Math.max(scope.peak, totals(scope, now, 60000).messages);
  scope.secondPeak = Math.max(
    scope.secondPeak ?? 0,
    totals(scope, now, 1000).messages
  );
  scope.last = now;
}

function admissionTime(
  scope,
  chat,
  broadcast,
  now,
  { group, cost, priority, paid }
) {
  const last = chat?.samples.at(-1);
  let due = Math.max(
    scope.until,
    chat?.until ?? 0,
    (scope.last ?? -Infinity) + scope.penalty
  );
  if (last) {
    due = Math.max(due, last[0] + 1000 * last[1]);
  }
  if (group && chat) {
    due = Math.max(due, windowEnd(chat, now, 60000, 20, cost));
  }
  if (broadcast) {
    due = Math.max(
      due,
      windowEnd(broadcast, now, 1000, paid ? 1000 : priority ? 30 : 26, cost)
    );
  }
  return due;
}
function metrics(state, now, request) {
  const { key, method, topic, group, target, write } = request;
  const keys = [
    [key, 'destination'],
    ['account', 'account'],
    [`method/${digest(method)}`, 'method'],
  ];
  if (target && write) {
    keys.push([`peer/${target}`, 'chat']);
    if (group) {
      keys.push([`group/${target}`, 'group']);
    }
    if (topic !== undefined) {
      keys.push([`topic/${digest([target, topic].join('/'))}`, 'topic']);
    }
  }
  if (write) {
    keys.push(['broadcast', 'broadcast']);
  }
  return keys.map(([id, kind]) => {
    const s = model(state, id, now);
    s.kind = kind;
    if (kind === 'method' || kind === 'destination') {
      s.method = method;
    }
    return s;
  });
}
function observeDelay(scopes, wait) {
  for (const s of scopes) {
    if (wait < 0) {
      s.skipped = (s.skipped ?? 0) + 1;
    } else {
      s.localDelayMs = (s.localDelayMs ?? 0) + wait;
    }
  }
}
function admission(state, now, request, id, limit) {
  const { write, cost, target, key } = request;
  state.queue = state.queue.filter((q) => q.expires > now);
  const scopes = metrics(state, now, request);
  const index = state.queue.findIndex((q) => q.id === id);
  const ahead = state.queue
    .slice(0, index < 0 ? undefined : index)
    .some((q) => q.key === key || (write && q.write && target === q.target));
  const scope = model(state, key, now);
  const chat =
    write && target ? model(state, `peer/${target}`, now) : undefined;
  const broadcast = write ? model(state, 'broadcast', now) : undefined;
  const due = admissionTime(scope, chat, broadcast, now, request);
  if (due > now || ahead) {
    if (index < 0 && state.queue.length >= limit) {
      state.counts.skipped++;
      observeDelay(scopes, -1);
      return -1;
    }
    const slot = {
      id,
      key,
      target,
      write,
      expires: Math.max(now, due) + 30000,
    };
    if (index < 0) {
      state.counts.throttles++;
      state.queue.push(slot);
    } else {
      state.queue[index] = slot;
    }
    const delay = Math.max(due - now, 25 * Number(ahead));
    observeDelay(scopes, delay);
    return ahead ? 'queued' : delay;
  }
  if (index >= 0) {
    state.queue.splice(index, 1);
  }
  for (const s of scopes) {
    record(s, now, write ? cost : 0);
  }
  state.counts.requests++;
  if (write) {
    state.counts.messages += cost;
  }
  return 0;
}

function refusal(error) {
  const e = TelegramError.from(error);
  const seconds = Number(e.retryAfter ?? waitSeconds(e.message));
  if (![420, 429].includes(Number(e.code)) && !Number.isFinite(seconds)) {
    return;
  }
  return {
    seconds,
    slow: /SLOWMODE/i.test(e.type ?? e.message),
    remote: Number(e.code) === 429,
  };
}

export class Pacing {
  constructor(journal) {
    Object.defineProperty(this, 'journal', { value: journal });
  }
  update(change) {
    return this.journal.transaction('limits', (state, now) => {
      state.scopes ??= {};
      state.queue ??= [];
      state.counts ??= {
        requests: 0,
        messages: 0,
        remote429: 0,
        floodWaits: 0,
        throttles: 0,
        skipped: 0,
      };
      for (const [key, s] of Object.entries(state.scopes)) {
        if (Math.max(s.last ?? 0, s.until, s.measured ?? 0) < now - 3600000) {
          delete state.scopes[key];
        }
      }
      return change(state, now);
    });
  }
  async acquire(request, signal) {
    const id = randomUUID();
    const {
      sleep = (ms, s) => delay(ms, undefined, { signal: s }),
      maxQueue = 512,
    } = this.journal.config;
    try {
      for (;;) {
        signal?.throwIfAborted();
        const { wait, at } = await this.update((s, t) => ({
          wait: admission(s, t, request, id, maxQueue),
          at: t,
        }));
        if (wait === 'queued') {
          // Contention polls wait for another transaction, not Telegram time.
          await delay(25, undefined, { signal });
          continue;
        }
        if (wait < 0) {
          throw new TelegramError('Admission queue full', {
            type: 'QUEUE_FULL',
          });
        }
        if (!wait) {
          return;
        }
        const deadline = beforeSend.current()?.value.deadline;
        const remaining = deadline === undefined ? Infinity : deadline - at;
        if (remaining <= wait) {
          throw Object.assign(new Error('Admission exceeds deadline'), {
            expired: true,
          });
        }
        const ms = at + wait - this.journal.now();
        if (ms > 0) {
          await sleep(Math.min(ms, 2147483647), signal);
        }
      }
    } catch (error) {
      await this.update((s, t) => {
        s.queue = s.queue.filter((q) => q.id !== id);
        if (signal?.aborted || error.expired) {
          s.counts.skipped++;
          observeDelay(metrics(s, t, request), -1);
        }
      });
      signal?.throwIfAborted();
      throw error;
    }
  }
  async observe(request, error) {
    const refusalInfo = error && refusal(error);
    if (error && !refusalInfo) {
      return;
    }
    await this.update((state, now) => {
      const scope = model(state, request.key, now);
      if (!refusalInfo) {
        if (scope.penalty && now >= scope.until) {
          scope.penalty = Math.floor(scope.penalty * 0.95);
        }
        return;
      }
      const { seconds, slow, remote } = refusalInfo;
      state.counts[remote ? 'remote429' : 'floodWaits']++;
      const affected =
        slow && request.target
          ? model(state, `peer/${request.target}`, now)
          : scope;
      affected.penalty = Math.min(60000, Math.max(1000, affected.penalty * 2));
      affected.measured = now;
      affected.retryReason = remote ? '429' : slow ? 'slow-mode' : 'flood-wait';
      affected.serverWaitMs =
        seconds > 0 ? Math.ceil(retryMilliseconds(seconds)) : undefined;
      const backoff =
        affected.penalty * (1 + (this.journal.config.random ?? Math.random)());
      const wait =
        seconds > 0
          ? Math.ceil(retryMilliseconds(seconds))
          : Math.ceil(backoff);
      affected.until = Math.max(affected.until, now + wait);
    });
  }
  operation(method, args, send) {
    if (
      [
        'start',
        'connect',
        'disconnect',
        'runUpdates',
        'stopUpdates',
        'saveSession',
      ].includes(method)
    ) {
      return send();
    }
    const [peer, media] = args;
    return this.run(
      method,
      { peer, media, operationArgs: args },
      args.at(-1),
      send
    );
  }
  async run(method, params, options, send) {
    const parent = active.current()?.value;
    if (
      !this.journal ||
      (parent?.method === method &&
        (!parent.stable ||
          !this.journal.stable ||
          parent.key === this.journal.key))
    ) {
      return await send();
    }
    const frame = delivery.current()?.value;
    if (frame?.runtime.journal.key === this.journal.key && outgoing(method)) {
      return frame.immediate(method, params, options, send, this);
    }
    return this.perform(method, params, options, send);
  }
  async perform(method, params = {}, options, send) {
    const request = describe(method, params, options);
    const timeout = options?.timeout;
    const scope =
      timeout === undefined
        ? undefined
        : createRequestScope(
            options,
            new TelegramError('Admission timed out', { type: 'QUEUE_TIMEOUT' })
          );
    const signal = scope?.signal ?? options?.signal;
    try {
      await this.acquire(request, signal);
      signal?.throwIfAborted();
    } catch (error) {
      if (beforeSend.current() && signal?.aborted) {
        throw new TelegramError('Delivery cancelled before admission', {
          type: 'NOT_SENT',
          cause: error,
        });
      }
      throw error;
    } finally {
      scope?.dispose();
    }
    try {
      await beforeSend.current()?.value();
      const result = await active.run(
        { method, key: this.journal.key, stable: this.journal.stable },
        send
      );
      await this.observe(request);
      return result;
    } catch (error) {
      await this.observe(request, error);
      throw error;
    }
  }
  importCooldowns(entries, dryRun) {
    const requests = entries.map(({ method, params, until }) => {
      if (!method || !params || !Number.isSafeInteger(until) || until < 0) {
        throw new Error('Invalid imported cooldown');
      }
      return { ...describe(method, params), until };
    });
    if (!dryRun && entries.length) {
      return this.update((s, t) => {
        for (const request of requests) {
          const [scope] = metrics(s, t, request);
          scope.until = Math.max(scope.until, request.until);
          scope.retryReason = 'imported';
        }
      });
    }
  }
  health() {
    if (!this.journal) {
      throw new Error('Shared admission is disabled');
    }
    return this.update((state, now) => ({
      ...state.counts,
      queued: state.queue.filter((q) => q.expires > now).length,
      sdkAttempts: 'unknown',
      stableAccount: this.journal.stable,
      scopes: Object.entries(state.scopes).map(([key, s]) => {
        model(state, key, now);
        const second = totals(s, now, 1000),
          minute = totals(s, now, 60000);
        const window = key === 'broadcast' ? second : minute;
        return {
          key,
          kind: s.kind ?? 'legacy',
          method: s.method,
          second,
          minute,
          ...window,
          estimate: { broadcast: 30, group: 20, chat: 1 }[s.kind],
          estimateWindowMs: s.kind === 'group' ? 60000 : 1000,
          localDelayMs: s.localDelayMs ?? 0,
          skipped: s.skipped ?? 0,
          retryReason: s.retryReason,
          serverWaitMs: s.serverWaitMs,
          source: s.penalty ? 'observed' : 'estimate',
          ageMs: now - (s.measured ?? s.last ?? now),
          peak: key === 'broadcast' ? (s.secondPeak ?? 0) : s.peak,
          usage: window.messages,
          cooldownMs: Math.max(0, s.until - now),
        };
      }),
    }));
  }
}
