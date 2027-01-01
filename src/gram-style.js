import { participantMethods } from './account-participants.js';
import {
  RpcOperations,
  historyRows,
  iterateHistory,
  normalize,
} from './operations.js';
import { camel, gramClassName } from './requests.js';
import { bindAccountMessage } from './account-message.js';
import { draftMethods } from './account-drafts.js';
import { accountMessageId } from './account-message-id.js';
import {
  accountTextSettings,
  clientParseMode,
  writeAccountText,
} from './account-text.js';
import { bindApiView } from './api.js';
import { accountCollection, collectionCount } from './account-collections.js';

function convert(value, context, origin) {
  if (value instanceof Uint8Array) {
    return Uint8Array.from(value);
  }
  if (Array.isArray(value)) {
    return value.map((entry) => convert(entry, context, origin));
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  const result = bindApiView(
    Object.fromEntries([
      ...Object.entries(value).map(([key, entry]) => [
        camel(key),
        convert(entry, context, origin),
      ]),
      ...(value._ ? [['className', gramClassName(value._)]] : []),
    ])
  );
  if (context && ['message', 'messageService'].includes(value._)) {
    context.operations.rememberMessage(value, origin);
    return bindAccountMessage(result, context, origin && convert(origin));
  }
  return result;
}

export function gramView(value) {
  return convert(normalize(value));
}

function draftView(draft, entity, inputEntity, mode) {
  if (draft?.className !== 'DraftMessage') {
    return undefined;
  }
  const { message, entities = [] } = draft;
  // Defer formatting so an unsupported entity cannot prevent dialog listing.
  let text;
  return {
    entity,
    inputEntity,
    date: draft.date,
    linkPreview: !draft.noWebpage,
    replyToMsgId: draft.replyTo?.replyToMsgId,
    rawText: message,
    get text() {
      return (text ??= writeAccountText(message, entities, mode));
    },
    get _text() {
      return this.text;
    },
    _rawText: message,
  };
}

function dialogView(entry, { wrap, style }) {
  const entity = wrap(entry.entity);
  const dialog = wrap(entry.dialog);
  const message = wrap(entry.message, entry.inputPeer);
  const inputEntity = wrap(entry.inputPeer);
  const type = entry.entity._;
  const id = type.startsWith('channel')
    ? BigInt(`-100${entity.id}`)
    : type.startsWith('chat')
      ? -BigInt(entity.id)
      : BigInt(entity.id);
  const title =
    entity.title ??
    [entity.firstName, entity.lastName].filter(Boolean).join(' ');
  return {
    dialog,
    entity,
    inputEntity,
    draft: draftView(dialog.draft, entity, inputEntity, style.parseMode),
    message,
    id,
    name: title,
    title,
    pinned: Boolean(dialog.pinned),
    folderId: dialog.folderId,
    archived: dialog.folderId !== undefined,
    date: message?.date,
    unreadCount: dialog.unreadCount,
    unreadMentionsCount: dialog.unreadMentionsCount,
    isUser: type === 'user',
    isChannel: type === 'channel',
    isGroup:
      ['chat', 'chatForbidden'].includes(type) ||
      (type === 'channel' && Boolean(entity.megagroup)),
  };
}

/** Data views and origin-bound messages share the selected canonical operations. */
export function createGramStyle(client, kind = 'gramjs') {
  const operations = new RpcOperations((request, options) =>
    client.invoke(request.method, request.params, options)
  );
  const entityViews = new WeakMap();
  const context = {
    client,
    kind,
    operations,
    wrap(value, origin) {
      const canonical = normalize(value);
      operations.remember(canonical);
      return convert(canonical, context, origin && normalize(origin));
    },
    viewEntity(value) {
      if (!entityViews.has(value)) {
        entityViews.set(value, context.wrap(value));
      }
      return entityViews.get(value);
    },
  };
  const wrap = context.wrap;
  async function sendMessage(peer, options) {
    const settings = accountTextSettings(client, options, true);
    const formatted =
      settings.parseMode !== undefined ||
      options.formattingEntities !== undefined ||
      options.entities !== undefined;
    return wrap(
      await client.route('sendMessage', (adapter) =>
        formatted && adapter.supports('invoke')
          ? operations.sendMessage(peer, options.message, settings)
          : adapter.execute('sendMessage', [peer, options.message, settings])
      )
    );
  }
  const style = {
    ...draftMethods(client, operations),
    ...participantMethods(context),
    get parseMode() {
      return clientParseMode(client, true);
    },
    set parseMode(mode) {
      client.setParseMode(mode);
    },
    setParseMode: (mode) => client.setParseMode(mode),
    invoke: async (...args) => wrap(await client.invoke(...args)),
    sendReaction: async (...args) =>
      wrap(await operations.sendReaction(...args)),
    getReactionUsers: async (...args) =>
      wrap(await operations.getReactionUsers(...args)),
    sendMessage,
    async sendFile(peer, options) {
      const settings = accountTextSettings(client, options, true);
      return wrap(
        await client.route('sendFile', (adapter) =>
          adapter.supports('invoke')
            ? operations.sendFile(peer, settings)
            : adapter.execute('sendFile', [peer, settings])
        )
      );
    },
    async sendAlbum(peer, files, options) {
      const settings = accountTextSettings(client, options, true);
      return wrap(
        await client.route('sendAlbum', (adapter) =>
          adapter.supports('invoke')
            ? operations.sendAlbum(peer, files, settings)
            : adapter.execute('sendAlbum', [peer, files, settings])
        )
      );
    },
    async getMe(options) {
      return wrap(await operations.getMe(options));
    },
    async getEntity(peer, options) {
      return wrap(await operations.getEntity(peer, options));
    },
    async getInputEntity(peer, options) {
      return wrap(await operations.getInputEntity(peer, options));
    },
    async getMessages(peer, options) {
      options = { ...options };
      if (Array.isArray(options.ids)) {
        options.ids = options.ids.slice();
      }
      options.signal?.throwIfAborted();
      if (Array.isArray(options.ids) && options.ids.length === 0) {
        return accountCollection([], 0);
      }
      const countOnly = options.limit === 0 && !options.ids;
      const input = await operations.resolvePeer(peer, options);
      const result = await operations.getMessagePage(
        input,
        countOnly ? { ...options, limit: 1 } : options
      );
      options.signal?.throwIfAborted();
      const total = options.ids
        ? [].concat(options.ids).length
        : collectionCount(result, 'messages');
      const messages = countOnly
        ? []
        : wrap(historyRows(result, options), input).map((message) =>
            message._ === 'messageEmpty' ? undefined : message
          );
      return accountCollection(messages, total);
    },
    async getRichMessage(peer, message, options) {
      options?.signal?.throwIfAborted();
      const id = accountMessageId(message);
      const input = await operations.resolvePeer(peer, options);
      return wrap(await operations.getRichMessage(input, id, options), input);
    },
    async *iterMessages(peer, { includeEmpty = false, ...options } = {}) {
      let input;
      const getPage = async (page) => {
        input ??= await operations.resolvePeer(peer, page);
        return operations.getMessages(input, page);
      };
      for await (const message of iterateHistory(getPage, options)) {
        if (message._ !== 'messageEmpty') {
          yield wrap(message, input);
        } else if (includeEmpty) {
          yield undefined;
        }
      }
    },
    async *iterDialogs(options) {
      for await (const entry of operations.iterDialogs(options)) {
        yield dialogView(entry, context);
      }
    },
    async getDialogs(options) {
      const dialogs = [];
      let total = 0;
      for await (const entry of operations.iterDialogs(options, (result) => {
        total = collectionCount(result, 'dialogs');
      })) {
        dialogs.push(dialogView(entry, context));
      }
      return accountCollection(dialogs, total);
    },
  };
  context.style = style;
  return style;
}
