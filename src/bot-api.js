import { parseBotJson } from './bot-json.js';
import { checkedBotIdentity, checkedBotMethods } from './bot-checked.js';
import { validProviderFailure, validProviderStatus } from './portable.js';
import { journal } from './journal.js';
import { joinBytes } from './bytes.js';
import { Pacing } from './pacing.js';
import { TelegramError, botApiError, setupFailure } from './errors.js';
import { methodProxy } from './requests.js';
import { botTextParams } from './formatting.js';
import { uploadBody } from './bot-api-upload.js';
import { BotOperations, checkFilePath } from './bot-operations.js';
import {
  readResponseBytes,
  streamResponse,
  createRequestScope,
  validateByteLimit,
  validateTimeout,
} from './http.js';

export { stringify } from './bot-api-upload.js';

function validEnvelope(body, status) {
  if (body?.ok === true) {
    return Object.hasOwn(body, 'result') && !Object.hasOwn(body, 'error_code');
  }
  if (body?.ok !== false || Object.hasOwn(body, 'result')) {
    return false;
  }
  const { error_code: code, parameters = {} } = body;
  if (
    !parameters ||
    typeof parameters !== 'object' ||
    Array.isArray(parameters)
  ) {
    return false;
  }
  const { retry_after: seconds = 0 } = parameters;
  return (
    Number.isInteger(code) &&
    Number.isInteger(seconds) &&
    validProviderFailure(code, seconds) &&
    validProviderStatus(status, code)
  );
}

function expectedSize(response, size) {
  const length = response.headers.get('content-length');
  const encoding = response.headers.get('content-encoding');
  if (
    response.status !== 200 ||
    (encoding && encoding !== 'identity') ||
    (length !== null &&
      (!/^\d+$/.test(length) ||
        (size !== undefined && Number(length) !== size)))
  ) {
    response.body?.cancel().catch(() => {});
    throw new TelegramError('Bot API file download failed', {
      code: response.status,
    });
  }
  return size ?? (length === null ? undefined : Number(length));
}

function requestError(error, received, signal, controller) {
  // Once headers arrive, even a DNS-like reader error is ambiguous.
  const code = error?.cause?.code ?? error?.code;
  const setup = setupFailure(code);
  if (error instanceof TelegramError && !(received && setup)) {
    return error;
  }
  // Fetch error messages often contain the entire credential-bearing URL.
  return new TelegramError(
    signal?.aborted
      ? 'Bot API request cancelled'
      : controller.signal.aborted
        ? 'Bot API request timed out'
        : 'Bot API network request failed',
    {
      type: 'NETWORK_ERROR',
      code: !received && setup ? code : undefined,
    }
  );
}

/** Dependency-free transport for every Bot API method, including local servers. */
export class BotApi extends BotOperations {
  #token;
  constructor({
    token,
    durability,
    baseUrl = 'https://api.telegram.org',
    apiMode = 'bot',
    testEnv = false,
    fetch: fetcher = globalThis.fetch,
    attachmentFetch = fetcher,
    timeout = 30000,
    maxResponseBytes = 8 * 1024 * 1024,
    maxUploadBytes = 64 * 1024 * 1024,
    fileOptions,
  } = {}) {
    super(undefined, {
      token,
      apiRoot: baseUrl,
      apiMode,
      testEnv,
      ...fileOptions,
    });
    if (typeof token !== 'string' || !token || /[\s/?#]/.test(token)) {
      throw new TypeError('A bot token without URL delimiters is required');
    }
    if (!['bot', 'user'].includes(apiMode) || typeof testEnv !== 'boolean') {
      throw new TypeError('Invalid Bot API mode or environment');
    }
    validateTimeout(timeout);
    validateByteLimit(maxResponseBytes);
    validateByteLimit(maxUploadBytes);
    this.pacing = new Pacing(journal({ token, durability }, this));
    this.#token = token;
    this.apiMode = apiMode;
    this.testEnv = testEnv;
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.fetch = fetcher;
    this.attachmentFetch = attachmentFetch;
    this.timeout = timeout;
    this.maxResponseBytes = maxResponseBytes;
    this.maxUploadBytes = maxUploadBytes;
    this.api = methodProxy(this.callApi.bind(this));
    this.methods = checkedBotMethods(this.callApi.bind(this));
  }

  async whoAmI(options) {
    return checkedBotIdentity(await this.getMe(options));
  }

  async request(
    path,
    options = {},
    { signal, timeout = this.timeout } = {},
    consume
  ) {
    const scope = createRequestScope(
      { signal, timeout },
      new TelegramError('Bot API request timed out', { type: 'NETWORK_ERROR' })
    );
    const { controller, signal: combined } = scope;
    try {
      combined.throwIfAborted();
      const prepared =
        typeof options === 'function' ? await options(combined) : options;
      combined.throwIfAborted();
      let received = false;
      try {
        const response = await this.fetch(`${this.baseUrl}/${path}`, {
          ...prepared,
          redirect: 'error',
          signal: combined,
        });
        received = true;
        return await consume(response, combined);
      } catch (error) {
        throw requestError(error, received, signal, controller);
      }
    } finally {
      scope.dispose();
    }
  }

  async callApi(method, params = {}, options) {
    if (!/^[a-zA-Z][a-zA-Z0-9]*$/.test(method)) {
      throw new TypeError('Invalid Bot API method');
    }
    options?.signal?.throwIfAborted();
    return await this.pacing.run(method, params, options, (body = params) =>
      this.perform(method, body, options)
    );
  }
  async perform(method, params, options) {
    const { response, envelope } = await this.request(
      `${this.apiMode}${this.#token}${this.testEnv ? '/test' : ''}/${method}`,
      async (signal) => ({
        method: 'POST',
        ...(await uploadBody(botTextParams(params), {
          maxBytes: this.maxUploadBytes,
          signal,
          fetch: this.attachmentFetch,
        })),
      }),
      options,
      async (response, signal) => {
        const bytes = await readResponseBytes(response, {
          maxBytes: this.maxResponseBytes,
          signal,
        });
        let envelope;
        try {
          envelope = parseBotJson(bytes);
        } catch {
          throw new TelegramError('Bot API returned invalid JSON', {
            code: response.status,
            type: 'INVALID_RESPONSE',
          });
        }
        return { response, envelope };
      }
    );
    if (!validEnvelope(envelope, response.status)) {
      throw new TelegramError('Bot API returned an invalid envelope', {
        code: response.status,
        type: 'INVALID_RESPONSE',
      });
    }
    if (envelope.ok !== true) {
      const error = botApiError(
        {
          ...envelope,
          description: String(
            envelope.description ?? 'Bot API request failed'
          ).replaceAll(this.#token, '[redacted]'),
        },
        { method }
      );
      error.httpStatus = response.status;
      throw error;
    }
    if (response.status !== 200) {
      throw new TelegramError(
        'Bot API returned success with an unexpected HTTP status',
        {
          code: response.status,
          type: 'INVALID_RESPONSE',
        }
      );
    }
    return envelope.result;
  }

  async downloadMedia(fileId, options = {}) {
    const chunks = [];
    const length = await this.downloadTo(
      fileId,
      (chunk) => {
        chunks.push(chunk);
      },
      options
    );
    return joinBytes(chunks, length);
  }

  async downloadTo(fileId, consume, options = {}) {
    if (
      typeof fileId !== 'string' ||
      !fileId ||
      typeof consume !== 'function'
    ) {
      throw new TypeError('A file ID and download consumer are required');
    }
    const maxBytes = options.maxBytes ?? 64 * 1024 * 1024;
    validateByteLimit(maxBytes);
    const file = await this.callApi('getFile', { file_id: fileId }, options);
    checkFilePath(file?.file_path);
    if (
      file.file_size !== undefined &&
      (!Number.isSafeInteger(file.file_size) || file.file_size < 0)
    ) {
      throw new TelegramError('Invalid Bot API file size', {
        type: 'INVALID_RESPONSE',
      });
    }
    if (file.file_size > maxBytes) {
      throw new TelegramError('File exceeds byte limit', {
        type: 'RESPONSE_TOO_LARGE',
      });
    }
    return this.request(
      `file/${this.apiMode}${this.#token}${this.testEnv ? '/test' : ''}/${file.file_path}`,
      { headers: { 'accept-encoding': 'identity' } },
      options,
      async (response, signal) => {
        const expected = expectedSize(response, file.file_size);
        const length = await streamResponse(
          response,
          { maxBytes: file.file_size ?? maxBytes, signal },
          consume
        );
        if (expected !== undefined && expected !== length) {
          throw new TelegramError('Incomplete Bot API file', {
            type: 'INVALID_RESPONSE',
          });
        }
        return length;
      }
    );
  }
}
