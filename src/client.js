import { accountRecovery } from './recovery.js';
import { journal } from './journal.js';
import { Pacing } from './pacing.js';
import { TelegramError, UnsupportedError } from './errors.js';
import { methodProxy, requestOf, nativeTlObjects } from './requests.js';
import { iterateHistory } from './operations.js';
import { botTextParams } from './formatting.js';
import { withConnection } from './lifecycle.js';
import { createGramStyle } from './gram-style.js';
import {
  clientParseMode,
  setClientParseMode,
  copyClientParseMode,
  accountTextSettings,
} from './account-text.js';

export class Anygram {
  constructor(options = {}) {
    const { adapters = [], backend, debug, parseMode } = options;
    this.pacing =
      options.pacing ??
      new Pacing(journal(options, adapters[0]?.client ?? adapters[0] ?? this));
    if (parseMode !== undefined) {
      this.setParseMode(parseMode);
    }
    this.adapters = [...adapters];
    this.debug = debug;
    const names = this.adapters.map((adapter) => adapter.name);
    if (names.length !== new Set(names).size) {
      throw new TypeError('Adapter names must be unique');
    }
    if (backend && !names.includes(backend)) {
      throw new TypeError(`Unknown backend: ${backend}`);
    }
    this.selected = backend;
    const route = () =>
      this.adapters.find((a) => !this.selected || this.selected === a.name);
    this.recovery = accountRecovery(
      this,
      this.pacing,
      () => route()?.name,
      undefined,
      route()?.protocol
    );
    if (options.durability?.onUpdate) {
      this.recovery.start();
    }
    this.raw = methodProxy(this.invoke.bind(this));
    this.api = methodProxy(this.callBotApi.bind(this));
    this.telegram = this.api;
    this.gramjs = createGramStyle(this);
    this.teleproto = createGramStyle(this, 'teleproto');
    this.mtcute = {
      call: this.invoke.bind(this),
      sendText: this.sendMessage.bind(this),
    };
    this.mtproto = { call: this.invoke.bind(this) };
  }

  withBackend(backend) {
    return copyClientParseMode(
      this,
      new Anygram({
        adapters: this.adapters,
        backend,
        pacing: this.pacing,
        debug: this.debug,
      })
    );
  }

  get parseMode() {
    return clientParseMode(this);
  }
  set parseMode(mode) {
    setClientParseMode(this, mode);
  }
  setParseMode(mode) {
    this.parseMode = mode;
  }

  withConnection(task, options) {
    return withConnection(this, task, options);
  }

  backend(name = this.selected ?? this.adapters[0]?.name) {
    const adapter = this.adapters.find((candidate) => candidate.name === name);
    if (!adapter) {
      throw new TypeError(`Unknown backend: ${name}`);
    }
    return adapter.extended ?? adapter.client;
  }

  capabilities() {
    const operations = [
      'bot',
      'invoke',
      'tdlib',
      'sendMessage',
      'iterDownload',
      'iterDialogs',
      'iterDownloadEncryptedFile',
      ...forwarded,
    ];
    return this.adapters.map((adapter) => ({
      name: adapter.name,
      protocol: adapter.protocol,
      version: 1,
      operations: {
        iterMessages: !!adapter.supports('getMessages'),
        ...Object.fromEntries(
          operations.map((op) => [op, !!adapter.supports(op)])
        ),
      },
    }));
  }

  async route(operation, execute) {
    const adapter = this.adapters.find(
      (candidate) =>
        (!this.selected || candidate.name === this.selected) &&
        candidate.supports(operation)
    );
    if (!adapter) {
      throw new UnsupportedError(
        operation,
        this.selected ??
          (this.adapters.length === 1 ? this.adapters[0].name : undefined)
      );
    }
    // Intentionally log metadata only. Tokens, sessions, peers and message
    // contents never enter the default-off diagnostic callback.
    this.debug?.({ event: 'request', backend: adapter.name, operation });
    try {
      const result = await execute(adapter);
      this.debug?.({ event: 'response', backend: adapter.name, operation });
      return result;
    } catch (error) {
      this.debug?.({ event: 'error', backend: adapter.name, operation });
      throw TelegramError.from(error, adapter.name);
    }
  }

  invoke(method, params, options) {
    if (method && typeof method === 'object') {
      options ??= params;
    }
    const request = requestOf(method, params);
    return this.route('invoke', async (adapter) => {
      if (nativeTlObjects.has(method)) {
        await method.resolve(
          {
            getInputEntity: (peer, settings) =>
              adapter.execute('getInputEntity', [peer, settings], this.pacing),
          },
          options
        );
        options?.signal?.throwIfAborted();
        Object.assign(request, requestOf(method));
      }
      return this.pacing.run(request.method, request.params, options, () =>
        adapter.invoke(request, options)
      );
    });
  }

  call(method, params, options) {
    return this.invoke(method, params, options);
  }

  callTdlib(method, params = {}, options) {
    return this.route('tdlib', (adapter) =>
      this.pacing.run(method, params, options, (body = params) =>
        adapter.client.invoke({ ...body, _: method })
      )
    );
  }

  callBotApi(method, params = {}, options) {
    return this.route('bot', (adapter) =>
      this.pacing.run(method, params, options, (body = params) =>
        adapter.bot(method, botTextParams(body), options)
      )
    );
  }

  execute(operation, ...args) {
    return this.route(operation, (adapter) => {
      const index = {
        sendMessage: 2,
        editMessage: 1,
        sendFile: 1,
        sendAlbum: 2,
      }[operation];
      if (adapter.protocol === 'mtproto' && index !== undefined) {
        args[index] = accountTextSettings(this, args[index]);
        if (
          [undefined, null].includes(args[index].parseMode) &&
          ['gramjs', 'teleproto'].includes(adapter.kind)
        ) {
          args[index] = { ...args[index], parseMode: false };
        }
      }
      if (adapter.managed) {
        return adapter.execute(operation, args, this.pacing);
      }
      return this.pacing.operation(operation, args, () =>
        adapter.execute(operation, args)
      );
    });
  }

  sendMessage(peer, text, options = {}) {
    if (text && typeof text === 'object') {
      const { message, text: content, ...embedded } = text;
      return this.execute('sendMessage', peer, message ?? content, {
        ...embedded,
        ...options,
      });
    }
    return this.execute('sendMessage', peer, text, options);
  }

  iterMessages(peer, options) {
    return iterateHistory((page) => this.getMessages(peer, page), options);
  }

  async *iterDownload(media, options) {
    yield* await this.execute('iterDownload', media, options);
  }

  async *iterDialogs(options) {
    yield* await this.execute('iterDialogs', options);
  }

  async *iterDownloadEncryptedFile(file, options) {
    yield* await this.execute('iterDownloadEncryptedFile', file, options);
  }
}

const forwarded = [
  'connect',
  'disconnect',
  'start',
  'getMe',
  'getFileLink',
  'getMessages',
  'getRichMessage',
  'getDialogs',
  'getEntity',
  'getInputEntity',
  'getContacts',
  'getGreetingStickers',
  'downloadFile',
  'downloadProfilePhoto',
  'getParticipants',
  'sendFile',
  'sendAlbum',
  'uploadFile',
  'uploadEncryptedFile',
  'downloadEncryptedFile',
  'downloadMedia',
  'downloadTo',
  'editMessage',
  'deleteMessages',
  'forwardMessages',
  'sendReaction',
  'getReactionUsers',
  'searchMessages',
  'resolvePeer',
  'joinChat',
  'checkChatInvite',
  'getNotifySettings',
  'leaveChat',
  'archiveChat',
  'muteChat',
  'addContact',
  'saveSession',
  'runUpdates',
  'stopUpdates',
  'watchChannel',
  'unwatchChannel',
];
for (const operation of forwarded) {
  Anygram.prototype[operation] = function (...args) {
    return this.execute(operation, ...args);
  };
}
