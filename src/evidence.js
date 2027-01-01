import {
  serverMessageId,
  validAlbumSize,
  validMessageBatchSize,
} from './portable.js';
import { digest, pack } from './journal.js';
import { outgoing } from './pacing.js';
import { HTMLParser } from './account-html.js';
import { MarkdownV2Parser } from './account-markdown.js';

import { samePeer } from './account-message-id.js';
export { peerId } from './account-message-id.js';

function exact(id) {
  return (
    (typeof id === 'number' && Number.isSafeInteger(id)) ||
    (['string', 'bigint'].includes(typeof id) && /^-?\d+$/.test(String(id)))
  );
}
function same(a, b) {
  return (
    (a === undefined && b === undefined) ||
    (exact(a) && exact(b) && String(a) === String(b))
  );
}
function entity(e) {
  const name = (e.type?._ ?? e.type ?? e.className ?? e._)
    .replace(/^textEntityType/i, '')
    .replace(/^messageEntity/i, '')
    .replaceAll('_', '')
    .toLowerCase();
  const type =
    {
      strike: 'strikethrough',
      mentionname: 'textmention',
      texturl: 'textlink',
    }[name] ?? name;
  return JSON.stringify([
    type,
    e.offset,
    e.length,
    e.url,
    e.language || undefined,
    String(e.user?.id ?? e.userId ?? e.user_id ?? ''),
    String(e.custom_emoji_id ?? e.documentId ?? e.document_id ?? ''),
  ]);
}
function rendered(request) {
  const td = request.input_message_content ?? request;
  const formatted = td.text ?? td.caption;
  if (typeof formatted?.text === 'string') {
    return [formatted.text, formatted.entities ?? []];
  }
  const caption = request.caption !== undefined;
  const raw = caption ? request.caption : (request.text ?? request.message);
  if (raw === undefined) {
    return [];
  }
  if (request.parse_mode) {
    const mode = request.parse_mode.toLowerCase();
    if (!['html', 'markdown', 'markdownv2'].includes(mode)) {
      throw new Error('Unknown parse mode');
    }
    return (mode === 'html' ? HTMLParser : MarkdownV2Parser).parse(raw);
  }
  return [raw, (caption ? request.caption_entities : request.entities) ?? []];
}
function content(m, request) {
  const [text, entities] = rendered(request);
  if (text === undefined) {
    return true;
  }
  const formatted = m.content?.text ?? m.content?.caption;
  const actual = formatted?.text ?? m.text ?? m.message ?? m.caption;
  if (typeof text !== 'string' || text !== actual) {
    return false;
  }
  const expected = entities.map(entity).sort();
  const received = (
    formatted?.entities ??
    m.entities ??
    m.caption_entities ??
    []
  ).map(entity);
  // Telegram discovers URLs, commands and similar lexical entities automatically.
  const explicit = received.filter(
    (e) =>
      expected.includes(e) ||
      !/^\["(?:url|email|mention|hashtag|botcommand|phonenumber|cashtag)"/.test(
        e
      )
  );
  return JSON.stringify(expected) === JSON.stringify(explicit.sort());
}
function matchesChat(m, p) {
  const chat =
    typeof p.chat_id === 'string' && p.chat_id.startsWith('@')
      ? m.chat?.username?.toLowerCase() === p.chat_id.slice(1).toLowerCase()
      : same(m.chat?.id, p.chat_id);
  if (
    !chat ||
    !exact(m.chat?.id) ||
    m.business_connection_id !== p.business_connection_id
  ) {
    return false;
  }
  return true;
}
function botRoute(m, p, sender) {
  if (!matchesChat(m, p)) {
    return false;
  }
  const bot = p.business_connection_id ? m.sender_business_bot : m.from;
  if (!exact(bot?.id) || (sender !== undefined && !same(bot.id, sender))) {
    return false;
  }
  if (
    bot?.is_bot === false ||
    (!p.business_connection_id && m.sender_business_bot)
  ) {
    return false;
  }
  return (
    same(m.message_thread_id, p.message_thread_id) &&
    same(m.direct_messages_topic?.topic_id, p.direct_messages_topic_id)
  );
}
function original(m, p) {
  const reply = p.reply_parameters?.message_id ?? p.reply_to_message_id;
  if (reply === undefined) {
    return true;
  }
  const target = m.reply_to_message ?? m.external_reply;
  if (
    p.originalSender !== undefined &&
    target?.from &&
    !same(target.from.id, p.originalSender)
  ) {
    return false;
  }
  return same(target?.message_id, reply) && originalChat(m, p, target, reply);
}
function originalChat(m, p, target, reply) {
  const chat = p.reply_parameters?.chat_id ?? m.chat.id;
  if (
    (p.reply_parameters?.chat_id !== undefined && !target?.chat) ||
    (m.external_reply && (!target?.chat || m.reply_to_message)) ||
    (same(chat, m.chat.id) && same(m.message_id, reply))
  ) {
    return false;
  }
  return !target?.chat || same(target.chat.id, chat);
}
const randomId = (p) => p.random_id ?? p.randomId;
function mapped(updates, p, edit) {
  const tokens =
    (p.multi_media ?? p.multiMedia)?.map(randomId) ?? [randomId(p)].flat();
  const messages = updates
    .map((u) => u.message)
    .filter((m) => m?.id !== undefined);
  if (tokens[0] === undefined) {
    return edit ? messages : [];
  }
  if (
    !tokens.every(exact) ||
    new Set(tokens.map(String)).size !== tokens.length
  ) {
    return [];
  }
  const mappings = updates.filter((u) =>
    /^updateMessageID$/i.test(u._ ?? u.className)
  );
  if (mappings.length !== tokens.length) {
    return [];
  }
  return tokens.map((token) => {
    const matches = mappings.filter((u) => same(randomId(u), token));
    if (matches.length !== 1) {
      return;
    }
    const [mapping] = matches;
    const bodies = messages.filter((m) => same(m.id, mapping.id));
    return bodies.length > 1 ? undefined : (bodies[0] ?? mapping);
  });
}
const messagePeer = (m) => m.peer_id ?? m.peerId ?? m.chat_id;
const sendPeer = (p) => p.to_peer ?? p.toPeer ?? p.peer ?? p.chat_id;
function nativeRoute(m, p, sender) {
  const peer = messagePeer(m);
  const to = sendPeer(p);
  if (
    !peer ||
    !samePeer(peer, to) ||
    m.out === false ||
    m.is_outgoing === false
  ) {
    return false;
  }
  return nativeSender(m, sender);
}
function nativeSender(m, sender) {
  const from = m.from_id ?? m.fromId ?? m.sender_id;
  return sender === undefined
    ? m.out === true || m.is_outgoing === true
    : samePeer(from, { _: 'peerUser', user_id: sender });
}
function nativeReply(m, p) {
  const expected = p.reply_to ?? p.replyTo ?? {};
  const reply = m.reply_to ?? m.replyTo ?? {};
  const id = replyId(expected) ?? p.reply_to_message_id;
  return (
    same(id, replyId(reply)) &&
    nativeOriginal(m, p, expected, reply, id) &&
    same(
      expected.top_msg_id ?? expected.topMsgId ?? p.message_thread_id,
      reply.reply_to_top_id ?? reply.replyToTopId ?? m.message_thread_id
    )
  );
}
const replyId = (r) => r.reply_to_msg_id ?? r.replyToMsgId ?? r.message_id;
const replyPeer = (r) => r.reply_to_peer_id ?? r.replyToPeerId ?? r.chat_id;
function nativeOriginal(m, p, expected, reply, id) {
  const destination = sendPeer(p);
  const original = replyPeer(expected) ?? destination;
  return (
    samePeer(original, replyPeer(reply) ?? messagePeer(m)) &&
    !(same(id, m.id) && samePeer(original, destination))
  );
}
function validPart(m, p, ctx, index) {
  if (!m || m.sending_state || m.sendingState) {
    return false;
  }
  if (ctx.edit && !same(ctx.bot ? m.message_id : m.id, p.message_id ?? p.id)) {
    return false;
  }
  if (ctx.limited && Object.keys(m).length === 1) {
    return true;
  }
  return route(m, p, ctx, index) && content(m, ctx.media?.[index] ?? p);
}
function route(m, p, ctx, index) {
  if (ctx.bot) {
    if (
      !botRoute(m, p, ctx.sender) ||
      ((!index || m.reply_to_message || m.external_reply) && !original(m, p))
    ) {
      return false;
    }
  } else if (!nativeRoute(m, p, ctx.sender) || !nativeReply(m, p)) {
    return false;
  }
  return true;
}
function partsOf(value, p, protocol, edit) {
  if (protocol === 'mtproto') {
    if (Array.isArray(value?.updates)) {
      return mapped(value.updates, p, edit);
    }
    if (randomId(p) !== undefined || p.multi_media || p.multiMedia) {
      return [];
    }
  }
  if (Array.isArray(value)) {
    return value;
  }
  if (protocol === 'tdlib' && Array.isArray(value?.messages)) {
    return value.messages;
  }
  return [value];
}
function cardinality(ids, media, p, bot) {
  const count =
    media?.length ??
    p.message_ids?.length ??
    (Array.isArray(p.id) ? p.id.length : 1);
  if (
    !count ||
    (bot && p.message_ids !== undefined && !validMessageBatchSize(count)) ||
    ids.length !== count ||
    !ids.every(
      (id) =>
        (!bot ||
          (Number.isSafeInteger(Number(id)) && serverMessageId(Number(id)))) &&
        exact(id) &&
        /^[1-9]\d*$/.test(String(id))
    ) ||
    new Set(ids.map(String)).size !== count
  ) {
    return;
  }
  return true;
}
function sameAlbum(parts, bot) {
  if (bot) {
    const id = parts[0]?.media_group_id;
    return (
      validAlbumSize(parts.length) &&
      typeof id === 'string' &&
      id !== '' &&
      parts.every((m) => m.media_group_id === id)
    );
  }
  const group = (m) =>
    m.media_group_id ?? m.grouped_id ?? m.groupedId ?? m.media_album_id;
  const [first, ...rest] = parts;
  return rest.every((m) => String(group(m)) === String(group(first)));
}
function verify(method, value, p, protocol, sender) {
  const bot = protocol === 'bot';
  const edit = /^(messages\.)?edit/i.test(method);
  if (bot && value === true && edit && p.inline_message_id) {
    return { accepted: true, ids: [], kind: 'inline' };
  }
  const limited = bot && /^(copyMessages?|forwardMessages)$/.test(method);
  const media = batchMedia(p);
  const parts = partsOf(value, p, protocol, edit);
  const ids = parts.map((m) => (bot ? m?.message_id : m?.id));
  if (!cardinality(ids, media, p, bot)) {
    return;
  }
  if (media && !sameAlbum(parts, bot)) {
    return;
  }
  const ctx = { edit, limited, bot, sender, media };
  if (!parts.every((m, i) => validPart(m, p, ctx, i))) {
    return;
  }
  return {
    accepted: true,
    ids: ids.map(String),
    kind: limited ? 'limited' : 'message',
    operation: value?.receipt
      ? digest(JSON.stringify(pack(value.receipt)))
      : undefined,
  };
}
export function evidence(method, value, params, protocol = 'bot', sender, row) {
  if (!outgoing(method)) {
    return;
  }
  try {
    const request =
      params.operationArgs && method === 'sendMessage'
        ? { ...params, text: params.operationArgs[1] }
        : params;
    if (
      protocol === 'bot' &&
      row?.sender &&
      String(request.reply_parameters?.message_id) === row.id
    ) {
      return verify(
        method,
        value,
        { ...request, originalSender: row.sender },
        protocol,
        sender
      );
    }
    return verify(method, value, request, protocol, sender);
  } catch {
    // Malformed or unsupported rendering cannot establish acceptance.
    return undefined;
  }
}

// A TDLib local ID is meaningful only within its chat. A plain message
// cannot replace a pending send without the old-to-new ID association.
export function tdConfirmation(previous, update) {
  if (!previous?.sending_state) {
    return update;
  }
  if (
    update?._ === 'updateMessageSendSucceeded' &&
    exact(previous.id) &&
    same(update.old_message_id, previous.id) &&
    same(update.message?.chat_id, previous.chat_id)
  ) {
    return update.message;
  }
}

function batchMedia(p) {
  return (
    p.input_message_contents ??
    (Array.isArray(p.media) ? p.media : (p.multi_media ?? p.multiMedia))
  );
}
