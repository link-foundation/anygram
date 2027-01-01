import { parseBotJson } from './bot-json.js';
import { createHash } from 'node:crypto';
import process from 'node:process';
import {
  boundedWebhookUpdate,
  nodeWebhookInput,
  sameWebhookSecret,
  webhookHeader,
  webhookMode,
} from './bot-webhook-common.js';
import { webhookDeadline, webhookOptions } from './bot-webhook.js';

export function telegrafWebhookFilter(request) {
  return (
    request.method === 'POST' &&
    request.url === this.path &&
    (!this.secretToken ||
      sameWebhookSecret(request.headers[webhookHeader], this.secretToken))
  );
}

export function telegrafSecretPath(token) {
  return createHash('sha3-256')
    .update(token)
    .update(process.version)
    .digest('hex');
}

export function telegrafWebhookDomain(bot, { domain, path }) {
  const host = /^https?:\/\//.test(domain)
    ? new globalThis.URL(domain).host
    : domain;
  path ??= `/telegraf/${bot.secretPathComponent()}`;
  return { path, url: `https://${host}${path}` };
}

function preparsedUpdate(body, maxBytes) {
  if (body instanceof Uint8Array) {
    if (body.byteLength > maxBytes) {
      throw new RangeError('Webhook body exceeds byte limit');
    }
    return boundedWebhookUpdate(parseBotJson(body), maxBytes);
  }
  if (typeof body === 'string') {
    if (new globalThis.TextEncoder().encode(body).length > maxBytes) {
      throw new RangeError('Webhook body exceeds byte limit');
    }
    body = parseBotJson(body);
  }
  return boundedWebhookUpdate(body, maxBytes);
}

export function telegrafWebhook(bot, path = '/', options = {}) {
  const { secretToken, maxBytes, timeoutMilliseconds } = webhookOptions({
    ...options,
    timeoutMilliseconds: options.timeoutMilliseconds ?? 90000,
  });
  if (bot.recovery && !secretToken) {
    throw new Error('Durable webhook requires secretToken');
  }
  if (bot.running) {
    throw new Error('Bot is already running via long polling');
  }
  bot[webhookMode] = true;
  bot.recovery?.start();
  const filter = bot.webhookFilter.bind({ hookPath: path, path, secretToken });
  return async (
    request,
    response,
    next = () => {
      response.statusCode = 403;
      response.end();
    }
  ) => {
    if (
      (bot.recovery &&
        !sameWebhookSecret(request.headers[webhookHeader], secretToken)) ||
      !filter(request)
    ) {
      return next();
    }
    const input = nodeWebhookInput(request, maxBytes);
    let active = true;
    const task = Promise.resolve().then(async () => {
      let update;
      try {
        update =
          request.body === undefined || request.body === null
            ? await input.read()
            : preparsedUpdate(request.body, maxBytes);
      } catch (error) {
        if (active) {
          response.writeHead(error instanceof RangeError ? 413 : 415).end();
        }
        return;
      }
      await bot.recovery?.capture([update]);
      await bot.init();
      if (active) {
        await bot.handleUpdate(update, response);
      }
    });
    try {
      await webhookDeadline(task, 'throw', timeoutMilliseconds, [], () => {
        active = false;
      });
    } catch (error) {
      if (bot.recovery && !response.headersSent) {
        response.statusCode = 500;
        await bot.recovery.failure('webhookFailures');
      }
      throw error;
    } finally {
      active = false;
      input.close();
      if (response.writableEnded === false) {
        response.end();
      }
    }
  };
}

export async function createTelegrafWebhook(bot, { domain, path, ...extra }) {
  const target = telegrafWebhookDomain(bot, { domain, path });
  await bot.telegram.setWebhook(target.url, extra);
  return bot.webhookCallback(target.path, { secretToken: extra.secret_token });
}
