import { parseBotJson } from './bot-json.js';
import { nextOffset, stalePollOffset } from './portable.js';
import { recovery } from './recovery.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { classify, retryable, retryDelay } from './receipts.js';
import { journal } from './journal.js';
import { Pacing } from './pacing.js';
import { BotApi } from './bot-api.js';
import {
  telegrafApi,
  cloneTelegramApi,
  telegrafPollingKey,
  webhookReplyScope,
} from './telegraf-api.js';
import { launchTelegraf, stopTelegrafWebhook } from './telegraf-server.js';
import { Context, TelegrafContext, botApi, matchText } from './bot-context.js';
import { Composer } from './composer.js';
import { installTelegrafComposer } from './telegraf-composer.js';
import { BotError } from './bot-error.js';
import { TelegramError } from './errors.js';
import { pollingKey, acquirePolling, validatePolling } from './polling.js';
import { joinBytes } from './bytes.js';
import { taskContext } from './task-context.js';
import { callBotOperation } from './bot-operations.js';
import {
  frameworkWebhook,
  webhookDeadline,
  webhookOptions,
} from './bot-webhook.js';
import { sameWebhookSecret, webhookMode } from './bot-webhook-common.js';
import {
  telegrafWebhook,
  telegrafWebhookFilter,
  telegrafSecretPath,
  createTelegrafWebhook,
} from './telegraf-webhook.js';

/** Shared middleware runner usable with a native or adapted Bot API transport. */
export class Bot extends Composer {
  constructor(token, options = {}) {
    super();
    const transport = options.api ?? new BotApi({ ...options, token });
    this.pacing = new Pacing(journal({ ...options, token }, transport));
    const managed = managedTransport(transport, this.pacing);
    this.api = botApi(managed);
    this.telegram = botApi(managed, 'telegraf');
    this.recovery = recovery(this.pacing, {
      backend: () =>
        options.durability?.backend ??
        (Array.isArray(transport.adapters)
          ? (transport.selected ??
            transport.adapters.find((a) => a.supports('bot'))?.name)
          : undefined) ??
        (transport instanceof BotApi ? 'native' : undefined) ??
        this.constructor.name,
      handle: (update, work, response) =>
        this.dispatchContext.current()
          ? this.dispatch(update, response, work)
          : this.dispatchContext.run(0, () =>
              this.dispatch(update, response, work)
            ),
      send: (...args) => this.api.callApi(...args),
    });
    this.canUseWebhookReply = options.client?.canUseWebhookReply;
    this.botInfo = options.botInfo;
    this.offset = options.offset ?? 0;
    this.offsetAt = Date.now();
    this.seen = new Set();
    this.processing = new Set();
    this.dispatchContext = taskContext();
    this.queue = Promise.resolve();
    this.running = false;
    this[webhookMode] = false;
    this.Context = options.Context ?? Context;
    this.pollingKey = pollingKey(token, options);
  }
  catch(handler) {
    this.errorHandler = handler;
    return this;
  }
  async init() {
    if (this.botInfo) {
      return this.botInfo;
    }
    this.initialization ??= Promise.resolve().then(() => this.api.getMe());
    try {
      this.botInfo = await this.initialization;
      return this.botInfo;
    } finally {
      this.initialization = undefined;
    }
  }
  handleUpdate(update, response) {
    const context = this.dispatchContext.current();
    const depth = context ? context.value + 1 : 0;
    if (depth > 64) {
      return Promise.reject(
        new RangeError('Nested bot update depth limit exceeded')
      );
    }
    if (this.recovery) {
      return this.dispatchContext.run(depth, () =>
        this.recovery.receive(update, {
          nested: !!context,
          context: response,
        })
      );
    }
    const run = () =>
      this.dispatchContext.run(depth, () => this.dispatch(update, response));
    if (context) {
      return run();
    }
    const task = this.queue.then(run);
    this.queue = task.catch(() => {});
    return task;
  }
  async dispatch(update, response, work) {
    const scope = webhookReplyScope(
      this.api,
      cloneTelegramApi(this.telegram),
      response,
      this.canUseWebhookReply,
      work
    );
    try {
      if (!Number.isSafeInteger(update?.update_id)) {
        throw new TypeError('Invalid Telegram update_id');
      }
      if (
        (!work && this.seen.has(update.update_id)) ||
        this.processing.has(update.update_id)
      ) {
        return;
      }
      this.processing.add(update.update_id);
      try {
        return await this.#dispatchUpdate(update, scope, work);
      } finally {
        this.processing.delete(update.update_id);
      }
    } finally {
      scope.close();
    }
  }
  createContext(update, scope) {
    return new this.Context(update, scope.api, this.botInfo, scope.telegram);
  }
  runMiddleware(ctx) {
    return this.middleware()(ctx, () => {
      if (ctx.delivery) {
        ctx.delivery.unmatched = true;
      }
      return Promise.resolve();
    });
  }
  async #dispatchUpdate(update, scope, work) {
    const ctx = this.createContext(update, scope);
    if (work) {
      ctx.delivery = work;
    }
    let result;
    try {
      await this.emitUpdate?.(update);
      await this.runMiddleware(ctx);
      if (
        work?.unmatched &&
        !work.outcome &&
        !work.staged.length &&
        !work.index &&
        !work.explicit &&
        !this.emitUpdate
      ) {
        work.disposition('filtered');
      }
    } catch (error) {
      if (!this.errorHandler) {
        throw error;
      }
      if (work) {
        work.catching = true;
      }
      result = await this.errorHandler(
        Object.assign(new BotError(error, ctx), { cause: error })
      );
      if (work) {
        work.caught = true;
        throw error;
      }
    }
    this.seen.add(update.update_id);
    if (this.seen.size > 10000) {
      this.seen.delete(this.seen.values().next().value);
    }
    return result;
  }
  isRunning() {
    return this.running;
  }
  stop() {
    this.running = false;
    this.controller?.abort();
    this.recovery?.stop();
  }
  async poll(timeout, allowed_updates) {
    try {
      return await this.api.callApi(
        'getUpdates',
        { offset: this.offset, timeout, allowed_updates },
        { signal: this.controller.signal, timeout: (timeout + 10) * 1000 }
      );
    } catch (error) {
      if (this.controller.signal.aborted) {
        return [];
      }
      throw error;
    }
  }
  async start({
    maxPolls = Infinity,
    timeout = 30,
    allowed_updates,
    onStart,
  } = {}) {
    if (this[webhookMode]) {
      throw new Error('Bot already uses webhooks; long polling is unavailable');
    }
    if (this.running) {
      throw new Error('Bot is already running');
    }
    validatePolling(maxPolls, timeout);
    const release = acquirePolling(this.pollingKey);
    this.running = true;
    this.controller = new globalThis.AbortController();
    try {
      if (this.recovery) {
        this.offset =
          (await this.recovery.lead((timeout + 30) * 1000, this.offset)) ??
          this.offset;
      }
      await this.init();
      await onStart?.(this.botInfo);
      if (this.recovery) {
        if (maxPolls === Infinity) {
          this.recovery.start();
        } else {
          await this.recovery.start();
        }
        return await this.durablePoll(maxPolls, timeout, allowed_updates);
      }
      await this.#pollUpdates(maxPolls, timeout, allowed_updates);
    } finally {
      this.running = false;
      release();
      this.recovery?.stop();
      await this.recovery?.release();
    }
  }
  async #pollUpdates(maxPolls, timeout, allowed_updates) {
    for (let count = 0; this.running && count < maxPolls; count++) {
      if (this.offset > 0 && stalePollOffset(Date.now() - this.offsetAt)) {
        this.offset = 0;
      }
      const updates = await this.poll(timeout, allowed_updates);
      const received = Date.now();
      for (const update of updates) {
        await this.handleUpdate(update);
        this.offset = Math.max(this.offset, nextOffset(update.update_id));
        this.offsetAt = received;
        if (!this.running) {
          break;
        }
      }
    }
  }
  async durablePoll(maxPolls, timeout, allowed) {
    const runtime = this.recovery;
    let attempts = 0;
    for (let count = 0; this.running && count < maxPolls; count++) {
      const ms = (timeout + 30) * 1000;
      this.offset = (await runtime.lead(ms, this.offset)) ?? this.offset;
      let batch;
      try {
        batch = await webhookDeadline(
          this.poll(timeout, allowed),
          'throw',
          ms - 5000,
          [],
          () => this.controller.abort()
        );
        attempts = 0;
      } catch (error) {
        const reason = classify(error);
        await runtime.failure(reason === 'transport' ? 'stalls' : reason);
        if (
          !retryable(reason) ||
          ++attempts >= (runtime.config.maxAttempts ?? 6) ||
          count + 1 >= maxPolls
        ) {
          throw error;
        }
        await this.#waitForRetry(attempts, error);
        continue;
      }
      if (!this.running && !batch.length) {
        break;
      }
      this.offset =
        (await runtime.capture(batch, { poll: true })) ?? this.offset;
      if (runtime.config.captureOnly) {
        continue;
      }
      if (maxPolls === Infinity) {
        runtime.wake();
      } else {
        await runtime.reconcile({ signal: this.controller.signal });
      }
    }
  }
  async #waitForRetry(attempts, error) {
    if (!this.running) {
      return;
    }
    // Only a poll deadline needs a fresh signal. stop() aborts the run.
    if (this.controller.signal.aborted) {
      this.controller = new globalThis.AbortController();
    }
    const { signal } = this.controller;
    const { config } = this.recovery;
    const { delay } = retryDelay(attempts, error, config);
    const wait =
      config.sleep ?? ((ms, s) => sleep(ms, undefined, { signal: s }));
    try {
      await wait(Math.min(delay, 2147483647), signal);
    } catch (cause) {
      if (
        !signal.aborted ||
        (cause !== signal.reason && cause?.name !== 'AbortError')
      ) {
        throw cause;
      }
    }
  }
  launch(options) {
    return this.start(options);
  }
}

/** Telegraf command registration and launch style over the shared bot runner. */
export class Telegraf extends Bot {
  constructor(token, options = {}) {
    const telegram = telegrafApi(token, options);
    super(token, {
      ...options,
      api: telegram,
      Context: options.Context ?? TelegrafContext,
    });
    this.telegram = telegram;
    this.token = token;
    this.webhookFilter = telegrafWebhookFilter;
    this.context = {};
    this.contextType = options.contextType;
    this.handlerTimeout = webhookOptions({
      timeoutMilliseconds: options.handlerTimeout ?? 90000,
    }).timeoutMilliseconds;
  }
  createContext(update, scope) {
    const ctx = this.contextType
      ? new this.contextType(update, scope.telegram, this.botInfo)
      : super.createContext(update, scope);
    return Object.assign(ctx, this.context);
  }
  runMiddleware(ctx) {
    return webhookDeadline(
      Promise.resolve().then(() => super.runMiddleware(ctx)),
      'throw',
      this.handlerTimeout,
      [],
      () => {},
      () =>
        Object.assign(
          new Error(
            `Promise timed out after ${this.handlerTimeout} milliseconds`
          ),
          { name: 'TimeoutError' }
        )
    );
  }
  async handleUpdate(update, response) {
    await this.init();
    return super.handleUpdate(update, response);
  }
  get webhookReply() {
    return this.telegram.webhookReply;
  }
  set webhookReply(value) {
    this.telegram.webhookReply = value;
  }
  webhookCallback(path, options) {
    return telegrafWebhook(this, path, options);
  }
  secretPathComponent() {
    return telegrafSecretPath(this.token);
  }
  createWebhook(options) {
    return createTelegrafWebhook(this, options);
  }
  catch(handler) {
    return super.catch(({ error, ctx }) => handler(error, ctx));
  }
  start(...middleware) {
    return this.command('start', ...middleware);
  }
  launch(options, onLaunch) {
    return launchTelegraf(this, options, onLaunch, (polling) => {
      this.pollingKey = telegrafPollingKey(this.telegram);
      return super.start(polling);
    });
  }
  isRunning() {
    return super.isRunning() || !!this.webhookServer?.listening;
  }
  stop() {
    super.stop();
    stopTelegrafWebhook(this);
  }
}

installTelegrafComposer(Telegraf);

/** Event and positional-method facade used by node-telegram-bot-api 0.x. */
export class TelegramBot extends Bot {
  constructor(token, options = {}) {
    super(token, options);
    this.listeners = [];
    if (options.polling) {
      this.polling = Promise.resolve().then(() =>
        this.startPolling(
          typeof options.polling === 'object' ? options.polling : {}
        )
      );
      this.polling.catch((error) => this.emit('polling_error', error));
    }
  }
  on(event, callback) {
    this.listeners.push({ event, callback });
    return this;
  }
  once(event, callback) {
    this.listeners.push({ event, callback, once: true });
    return this;
  }
  onText(pattern, callback) {
    this.listeners.push({ event: 'message', pattern, callback });
    return this;
  }
  removeListener(event, callback) {
    this.listeners = this.listeners.filter(
      (entry) => entry.event !== event || entry.callback !== callback
    );
    return this;
  }
  removeAllListeners(event) {
    this.listeners = event
      ? this.listeners.filter((entry) => entry.event !== event)
      : [];
    return this;
  }
  async emit(event, value) {
    for (const entry of [...this.listeners]) {
      if (entry.event !== event) {
        continue;
      }
      const match = entry.pattern
        ? matchText(entry.pattern, value.text)
        : undefined;
      if (entry.pattern && !match) {
        continue;
      }
      if (entry.once) {
        this.listeners.splice(this.listeners.indexOf(entry), 1);
      }
      await entry.callback(value, match);
    }
  }
  async emitUpdate(update) {
    for (const [event, value] of Object.entries(update)) {
      if (event !== 'update_id') {
        await this.emit(event, value);
      }
    }
  }
  startPolling(options) {
    this.polling = this.start(options);
    return this.polling;
  }
  stopPolling() {
    this.stop();
    return this.polling ?? Promise.resolve();
  }
  processUpdate(update) {
    return this.handleUpdate(update);
  }
  sendMessage(chat, text, options, signal) {
    return this.api.sendMessage(chat, text, options, signal);
  }
  editMessageText(text, options) {
    return callBotOperation(this.api, 'editMessageText', { text }, options);
  }
  getChat(chat_id, options) {
    return callBotOperation(this.api, 'getChat', { chat_id }, options);
  }
  deleteMessage(chat, message, options) {
    return this.api.deleteMessage(chat, message, options);
  }
  answerCallbackQuery(id, options, signal) {
    return this.api.answerCallbackQuery(id, options, signal);
  }
}

export function webhookCallback(
  bot,
  adapter,
  options,
  timeoutMilliseconds,
  token
) {
  const configuration =
    typeof options === 'object'
      ? options
      : { onTimeout: options, timeoutMilliseconds, secretToken: token };
  if (adapter === undefined) {
    const native = webhookCallback(bot, configuration);
    const express = frameworkWebhook(bot, 'express', configuration);
    return (...args) =>
      typeof args[0]?.headers?.get === 'function'
        ? native(...args)
        : express(...args);
  }
  if (typeof adapter === 'string' || typeof adapter === 'function') {
    return frameworkWebhook(bot, adapter, configuration);
  }
  const { secretToken, maxBytes = 1024 * 1024 } = adapter;
  if (secretToken) {
    bot.recovery?.start();
  }
  return async (request) => {
    if (bot.recovery && !secretToken) {
      throw new Error('Durable webhook requires secretToken');
    }
    if (request.method !== 'POST') {
      return new Response('POST required', { status: 405 });
    }
    if (
      secretToken &&
      !sameWebhookSecret(
        request.headers.get('x-telegram-bot-api-secret-token'),
        secretToken
      )
    ) {
      return new Response('Forbidden', { status: 403 });
    }
    let update;
    try {
      const chunks = [];
      let length = 0;
      for await (const chunk of request.body ?? []) {
        length += chunk.length;
        if (length > maxBytes) {
          throw new TelegramError('Update exceeds webhook size limit');
        }
        chunks.push(chunk);
      }
      const bytes = joinBytes(chunks, length);
      update = parseBotJson(bytes);
      if (!Number.isSafeInteger(update?.update_id)) {
        throw new Error('Invalid update');
      }
    } catch {
      return new Response('Invalid update', { status: 400 });
    }
    try {
      let payload;
      await bot.handleUpdate(update, {
        send: (body) => {
          payload = body;
        },
      });
      return payload === undefined
        ? new Response('OK')
        : new Response(payload, {
            headers: { 'content-type': 'application/json' },
          });
    } catch {
      await bot.recovery?.failure('webhookFailures');
      return new Response('Update processing failed', { status: 500 });
    }
  };
}

function managedTransport(api, pacing) {
  const call = (api.callApi ?? api.callBotApi).bind(api);
  return {
    getFileLink: (...args) => api.getFileLink(...args),
    callApi: (method, params, options) =>
      pacing.run(method, params, options, (body = params) =>
        call(method, body, options)
      ),
  };
}
