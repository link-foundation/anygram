import { gramioOptions } from './gramio.js';
import { wrappergramUploads } from './wrappergram.js';
import { Anygram } from './client.js';
import { createAdapter } from './adapters.js';
import { BotApi } from './bot-api.js';
import { UnsupportedError } from './errors.js';
import { Session } from './session.js';

function proxyFileOptions(token, config, override) {
  const base = config.baseURL ?? 'https://api.telegram.org/bot';
  if (!base.endsWith('/bot')) {
    return override ? { token, ...override } : undefined;
  }
  return {
    token,
    apiRoot: base.slice(0, -4),
    testEnv: config.useTest === true,
    ...override,
  };
}

function botFileOptions(name, token, options, override) {
  if (name === 'gramio' || name === 'wrappergram') {
    const config = name === 'gramio' ? (options.api ?? {}) : options;
    return proxyFileOptions(token, config, override);
  }
  const config =
    name === 'telegraf'
      ? (options.telegram ?? {})
      : name === 'grammy'
        ? (options.client ?? {})
        : options;
  if (config.buildUrl && !override) {
    return undefined;
  }
  const apiRoot = config.apiRoot ?? 'https://api.telegram.org';
  return {
    token,
    apiRoot:
      name === 'telegraf' ? new globalThis.URL('.', apiRoot).href : apiRoot,
    apiMode: config.apiMode,
    testEnv: config.testEnv ?? config.environment === 'test',
    ...override,
  };
}

const botLibraries = {
  gramio: () => import('gramio'),
  wrappergram: () => import('wrappergram'),
  grammy: () => import('grammy'),
  telegraf: () => import('telegraf'),
  'node-telegram-bot-api': () => import('node-telegram-bot-api'),
};

export const botSdkNames = Object.freeze(Object.keys(botLibraries));

function botConfig(name, options) {
  if (name === 'gramio') {
    return gramioOptions(options);
  }
  if (name === 'wrappergram') {
    return {
      ...options,
      middlewares: [wrappergramUploads, ...(options.middlewares ?? [])],
    };
  }
  if (name === 'grammy') {
    const client = options.client ?? {};
    return {
      ...options,
      client: {
        ...client,
        baseFetchConfig: { ...client.baseFetchConfig, redirect: 'error' },
      },
    };
  }
  if (name === 'node-telegram-bot-api') {
    const fetch = options.fetch ?? globalThis.fetch;
    return {
      maxRetries: 0,
      ...options,
      fetch: (url, init) => fetch(url, { ...init, redirect: 'error' }),
    };
  }
  return options;
}

async function optionalLibrary(name, options) {
  const { apiId, apiHash, token, session, clientOptions = {} } = options;
  if (name === 'gramjs' || name === 'teleproto') {
    const module = await import(name === 'gramjs' ? 'telegram' : 'teleproto');
    const backendSession =
      session instanceof module.sessions.Session
        ? session
        : new module.sessions.StringSession(
            new Session(session ?? {}).save('gramjs')
          );
    await backendSession.load();
    return createAdapter(
      name,
      new module.TelegramClient(backendSession, apiId, apiHash, {
        deviceModel: 'Anygram',
        requestRetries: 1,
        floodSleepThreshold: 0,
        systemVersion: 'JavaScript',
        ...clientOptions,
      }),
      { Api: module.Api, onSession: options.onSession }
    );
  }
  if (name === 'mtcute') {
    const { TelegramClient } = await import('@mtcute/node');
    return createAdapter(
      name,
      new TelegramClient({ apiId, apiHash, ...clientOptions })
    );
  }
  if (name === 'mtproto') {
    const { default: MTProto } = await import('@mtproto/core');
    return createAdapter(
      name,
      new MTProto({ api_id: apiId, api_hash: apiHash, ...clientOptions })
    );
  }
  if (typeof name === 'string' && Object.hasOwn(botLibraries, name)) {
    const module = await botLibraries[name]();
    const Constructor = module.Bot ?? module.Telegraf ?? module.Telegram;
    const config = botConfig(name, clientOptions);
    return createAdapter(name, new Constructor(token, config), {
      singleRequestAgent: name === 'telegraf',
      maxUploadBytes: options.maxUploadBytes,
      timeout: options.timeout,
      fetch: options.fetch,
      fileOptions: botFileOptions(
        name,
        token,
        clientOptions,
        options.fileOptions
      ),
    });
  }
  throw new UnsupportedError(
    `Automatic construction for ${name}; pass an initialized adapter`
  );
}

/** Creates no network connections until the caller invokes an operation. */
export async function createClient(options = {}) {
  const {
    adapters = [],
    libraries = [],
    native = true,
    backend,
    debug,
    token,
  } = options;
  const savedSession = options.session ?? (await options.sessionStore?.load());
  const nativeOptions = {
    ...options,
    onSession: async (session) => {
      await options.sessionStore?.save(session);
      await options.onSession?.(session);
    },
  };
  const available = [...adapters];
  for (const library of libraries) {
    try {
      available.push(
        await optionalLibrary(library, {
          ...nativeOptions,
          session: savedSession,
        })
      );
    } catch (error) {
      const missing = ['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND'].includes(
        error.code
      );
      if (!missing || backend === library) {
        throw error;
      }
    }
  }
  let pacing;
  if (native) {
    if (token) {
      available.push(
        createAdapter('native', new BotApi(options), { kind: 'bot' })
      );
    } else {
      const { Mtproto } = await import('./mtproto.js');
      available.push(
        createAdapter(
          'native',
          new Mtproto({
            ...nativeOptions,
            ...(savedSession ? new Session(savedSession).options() : {}),
          }),
          { kind: 'mtproto' }
        )
      );
    }
    pacing = available.at(-1).client.pacing;
  }
  if (!available.length) {
    throw new UnsupportedError('No enabled Telegram backends');
  }
  return new Anygram({
    pacing,
    token,
    durability: options.durability,
    session: savedSession,
    authKey: options.authKey,
    adapters: available,
    backend,
    debug,
    parseMode: options.parseMode,
  });
}
