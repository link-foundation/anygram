import { UnsupportedError } from './errors.js';
import { gramRequest, objectRequest, nativeTlObjects } from './requests.js';
import { mtcuteRequest } from './mtcute.js';
import { RpcOperations } from './operations.js';
import { botRequester } from './bot-backend.js';
import { BotOperations } from './bot-operations.js';
import { InputFile } from './input-file.js';

const styles = {
  gramjs: {
    sendMessage: 'sendMessage',
    getMe: 'getMe',
    getMessages: 'getMessages',
    getDialogs: 'getDialogs',
    getEntity: 'getEntity',
    sendFile: 'sendFile',
    downloadMedia: 'downloadMedia',
    editMessage: 'editMessage',
    deleteMessages: 'deleteMessages',
    forwardMessages: 'forwardMessages',
    getParticipants: 'getParticipants',
  },
  mtcute: {
    sendMessage: 'sendText',
    getMe: 'getMe',
    getMessages: 'getHistory',
    getDialogs: 'getDialogs',
    getEntity: 'resolvePeer',
    sendFile: 'sendMedia',
    downloadMedia: 'downloadToBuffer',
    editMessage: 'editMessage',
    deleteMessages: 'deleteMessages',
    forwardMessages: 'forwardMessages',
    getParticipants: 'getChatMembers',
  },
};
const canonicalOperations = new Set([
  'getRichMessage',
  'sendReaction',
  'getReactionUsers',
  'iterDialogs',
  'checkChatInvite',
  'getNotifySettings',
]);

function formattedCaption(value) {
  return (
    typeof value?.text === 'string' ||
    (Array.isArray(value) &&
      (value.length > 10 ||
        value.some((entry) => typeof entry?.text === 'string')))
  );
}

function mediaFormatting(value) {
  return (
    value?.parseMode !== undefined ||
    value?.formattingEntities !== undefined ||
    value?.entities !== undefined ||
    formattedCaption(value?.caption)
  );
}

function hasFormattedEntities(operation, args) {
  if (operation === 'sendFile' || operation === 'sendAlbum') {
    const settings = operation === 'sendFile' ? args[1] : args[2];
    const files = operation === 'sendFile' ? args[1]?.file : args[1];
    return (
      mediaFormatting(settings) ||
      (Array.isArray(files) &&
        (files.length > 10 || files.some(mediaFormatting)))
    );
  }
  const options = args[{ sendMessage: 2, editMessage: 1 }[operation]];
  return (
    options?.parseMode !== undefined ||
    (operation === 'sendMessage' &&
      args[2]?.entities?.some((entity) => entity.type))
  );
}

function hasOwnedUpload(operation, args) {
  const file =
    operation === 'uploadFile'
      ? args[0]
      : operation === 'sendFile'
        ? args[1]?.file
        : operation === 'sendAlbum'
          ? args[1]
          : undefined;
  return (
    file instanceof InputFile ||
    (Array.isArray(file) &&
      (file.length > 10 ||
        file.some((entry) => (entry?.file ?? entry) instanceof InputFile)))
  );
}

function useCanonical(style, client, method, operation, args, fileOptions) {
  if (
    operation === 'getFileLink' &&
    client instanceof BotOperations &&
    !fileOptions
  ) {
    return false;
  }
  return (
    style !== 'gramjs' ||
    canonicalOperations.has(operation) ||
    (['getEntity', 'getInputEntity', 'resolvePeer'].includes(operation) &&
      args[1]?.verifyUsername === true) ||
    (['getMessages', 'getInputEntity'].includes(operation) &&
      args[1]?.untilEmpty === true) ||
    typeof client[method] !== 'function' ||
    hasFormattedEntities(operation, args) ||
    hasOwnedUpload(operation, args)
  );
}

export function createAdapter(
  name,
  client,
  { Api, kind = name, onSession, ...botOptions } = {}
) {
  if (!client || typeof client !== 'object') {
    throw new TypeError('An initialized backend client is required');
  }
  const style = kind === 'teleproto' ? 'gramjs' : kind;
  const bot = [
    'bot',
    'gramio',
    'wrappergram',
    'grammy',
    'telegraf',
    'node-telegram-bot-api',
  ].includes(style);
  const methods = styles[style] ?? {};
  const raw = style === 'mtproto' ? 'call' : 'invoke';
  const adapter = {
    name,
    kind,
    client,
    protocol: bot ? 'bot' : style === 'tdl' ? 'tdlib' : 'mtproto',
    supports(operation) {
      if (operation === 'bot') {
        return bot;
      }
      if (operation === 'tdlib') {
        return style === 'tdl' && typeof client.invoke === 'function';
      }
      if (operation === 'invoke') {
        return (
          !bot &&
          style !== 'tdl' &&
          typeof client[style === 'mtcute' ? 'call' : raw] === 'function'
        );
      }
      return (
        typeof client[methods[operation] ?? operation] === 'function' ||
        ((bot || adapter.supports('invoke')) &&
          typeof operations[operation] === 'function')
      );
    },
    async invoke(request, options) {
      if (style === 'gramjs') {
        if (
          !Api &&
          (!request.original?.getBytes || nativeTlObjects.has(request.original))
        ) {
          throw new UnsupportedError(
            'raw invocation requires the backend Api namespace',
            name
          );
        }
        return client.invoke(gramRequest(Api, request));
      }
      if (style === 'mtcute') {
        return client.call(await mtcuteRequest(request), options);
      }
      if (style === 'tdl') {
        throw new UnsupportedError(
          'MTProto RPCs require an MTProto backend; TDLib has a separate schema',
          name
        );
      }
      const { _: tag, ...params } = objectRequest(request);
      void tag;
      return client.call(request.method, params, options);
    },
    bot: botRequester(name, client, style, botOptions),
    managed: true,
    async execute(operation, args, pacing) {
      const method = methods[operation] ?? operation;
      if (
        (bot || adapter.supports('invoke')) &&
        typeof operations[operation] === 'function' &&
        useCanonical(
          style,
          client,
          method,
          operation,
          args,
          botOptions.fileOptions
        )
      ) {
        return managedOperations(pacing)[operation](...args);
      }
      const send = () => client[method](...args);
      if (operation === 'sendMessage' && style === 'gramjs') {
        if (pacing) {
          return pacing.operation(operation, args, () =>
            client[method](args[0], { ...args[2], message: args[1] })
          );
        }
        return client[method](args[0], { ...args[2], message: args[1] });
      }
      const result = await (pacing
        ? pacing.operation(operation, args, send)
        : send());
      if (operation === 'start' && onSession && client.session?.save) {
        await onSession(client.session.save());
      }
      return result;
    },
    extended: new Proxy(client, {
      get(target, key) {
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }),
  };
  const operations = bot
    ? new BotOperations(adapter.bot, botOptions.fileOptions)
    : new RpcOperations(adapter.invoke.bind(adapter));
  const views = new WeakMap();
  function managedOperations(pacing) {
    if (!pacing?.journal) {
      return operations;
    }
    if (!views.has(pacing)) {
      const view = bot
        ? new BotOperations(
            (method, params, options) =>
              pacing.run(method, params, options, (body = params) =>
                adapter.bot(method, body, options)
              ),
            botOptions.fileOptions
          )
        : new RpcOperations((r, o) =>
            pacing.run(r.method, r.params, o, () => adapter.invoke(r, o))
          );
      if (!bot) {
        view.peers = operations.peers;
        view.peerContexts = operations.peerContexts;
      }
      views.set(pacing, view);
    }
    return views.get(pacing);
  }
  return adapter;
}
