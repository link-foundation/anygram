import { accountMessageId } from './account-message-id.js';
import { markupEntities, markupText } from './account-markup.js';
import { accountTextParams, accountTextSettings } from './account-text.js';
import { canonicalValue, schemaDefinition } from './requests.js';
import { TlCodec } from './tl.js';

// A misspelled text option must never turn a save into an empty draft.
const controls = new Set(['signal', 'timeout', 'dc', 'migrate']);
const allowed = new Set([
  'message',
  'parseMode',
  'formattingEntities',
  'linkPreview',
  'invertMedia',
  'media',
  'effect',
  'suggestedPost',
  'richMessage',
  'replyTo',
  'topMsgId',
  'replyToPeerId',
  'quoteText',
  'quoteEntities',
  'quoteOffset',
  ...controls,
]);

function checkOptions(options, keys = allowed) {
  if (
    !options ||
    typeof options !== 'object' ||
    Array.isArray(options) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(options)) ||
    Object.keys(options).some((key) => !keys.has(key))
  ) {
    throw new TypeError('Expected draft options');
  }
  for (const flag of [options.linkPreview, options.invertMedia]) {
    if (flag !== undefined && typeof flag !== 'boolean') {
      throw new TypeError('Expected a boolean draft flag');
    }
  }
}

const present = (value) => value !== null && value !== undefined;
const isReply = (value) =>
  schemaDefinition(value?._ ?? value?.className)?.type === 'InputReplyTo';

function validateReply(reply) {
  if (reply._ === 'inputReplyToMessage') {
    accountMessageId(reply.reply_to_msg_id);
    if (present(reply.top_msg_id)) {
      accountMessageId(reply.top_msg_id);
    }
    if (present(reply.quote_text)) {
      markupText(reply.quote_text);
    }
    if (present(reply.quote_entities)) {
      markupEntities(markupText(reply.quote_text), reply.quote_entities);
    }
    if (
      present(reply.quote_offset) &&
      (!present(reply.quote_text) ||
        !Number.isInteger(reply.quote_offset) ||
        reply.quote_offset < 0)
    ) {
      throw new RangeError('Invalid draft quote offset');
    }
  }
  if (reply._ === 'inputReplyToStory') {
    accountMessageId(reply.story_id);
  }
  return reply;
}

async function draftReply(options, resolve) {
  const {
    replyTo,
    topMsgId,
    replyToPeerId,
    quoteText,
    quoteOffset,
    quoteEntities,
  } = options;
  const quoted = [replyToPeerId, quoteText, quoteOffset, quoteEntities].some(
    present
  );
  if (isReply(replyTo)) {
    if (quoted || present(topMsgId)) {
      throw new TypeError('Conflicting draft reply options');
    }
    return validateReply(canonicalValue(replyTo));
  }
  if (!present(replyTo) && quoted) {
    throw new TypeError('A draft quote requires a reply');
  }
  if (!present(replyTo) && !present(topMsgId)) {
    return undefined;
  }
  return validateReply({
    _: 'inputReplyToMessage',
    reply_to_msg_id: accountMessageId(replyTo ?? topMsgId),
    top_msg_id:
      present(replyTo) && present(topMsgId)
        ? accountMessageId(topMsgId)
        : undefined,
    quote_text: quoteText,
    quote_offset: quoteOffset,
    quote_entities: quoteEntities,
    reply_to_peer_id: !present(replyToPeerId)
      ? undefined
      : await resolve(replyToPeerId),
  });
}

let codec;
async function write(operations, method, params, options) {
  // Apply the same bounds and constructor checks before handing off to SDKs.
  (codec ??= new TlCodec()).encode({ _: method, ...params });
  const result = await operations.rpc(method, params, options);
  if (typeof result !== 'boolean') {
    throw new TypeError('Expected a Telegram Bool for the draft write');
  }
  return result;
}

export function draftMethods(client, operations) {
  async function saveDraft(entity, options = {}) {
    checkOptions(options);
    const settings = accountTextSettings(client, options, true);
    const { signal, timeout, dc, migrate, message = '' } = settings;
    const request = { signal, timeout, dc, migrate };
    signal?.throwIfAborted();
    markupText(message);
    const resolve = (peer) => operations.resolvePeer(peer, request);
    const content = message
      ? await accountTextParams(message, settings, resolve)
      : { message, entities: settings.formattingEntities ?? undefined };
    if (present(content.entities)) {
      markupEntities(content.message, content.entities);
    }
    const params = canonicalValue({
      ...content,
      no_webpage:
        settings.linkPreview === undefined ? undefined : !settings.linkPreview,
      invert_media: settings.invertMedia,
      media: settings.media,
      effect: settings.effect,
      suggested_post: settings.suggestedPost,
      rich_message: settings.richMessage,
      reply_to: await draftReply(settings, resolve),
      peer: await resolve(entity),
    });
    return write(operations, 'messages.saveDraft', params, request);
  }
  return {
    saveDraft,
    async clearDraft(entity, options = {}) {
      checkOptions(options, controls);
      return await saveDraft(entity, { ...options, message: '' });
    },
    async clearAllDrafts(options = {}) {
      checkOptions(options, controls);
      return await write(operations, 'messages.clearAllDrafts', {}, options);
    },
  };
}
