import { samePeer } from './account-message-id.js';
import {
  resolve,
  identity,
  readMessage,
  matchesMessage,
} from './account-target.js';
import { positive } from './telegram-id.js';
import { serverMessageId } from './portable.js';
import {
  isDialog,
  isPin,
  isReaction,
  validSchedule,
  webProblem,
} from './web-request.js';

function emptyDraft(draft) {
  return (
    draft === undefined ||
    (draft?._ === 'draftMessageEmpty' &&
      [undefined, 0, 1].includes(draft.flags) &&
      Object.keys(draft).every((key) => ['_', 'date', 'flags'].includes(key)))
  );
}

// An opaque or rich draft must never look like an empty composer.
function draftEvidence(draft) {
  if (emptyDraft(draft)) {
    return { emptyDraft: true };
  }
  if (
    draft?._ !== 'draftMessage' ||
    ![undefined, 0, 2, 8, 10].includes(draft.flags) ||
    draft.invert_media === true ||
    typeof draft.message !== 'string' ||
    !validSchedule(draft.date) ||
    Object.keys(draft).some(
      (key) =>
        ![
          '_',
          'flags',
          'date',
          'message',
          'no_webpage',
          'invert_media',
          'entities',
        ].includes(key)
    ) ||
    (draft.entities !== undefined &&
      (!Array.isArray(draft.entities) || draft.entities.length))
  ) {
    return;
  }
  return { text: draft.message, draftDate: draft.date };
}

async function dialogEvidence(client, chat, peer, signal, operation) {
  const result = await client.invoke(
    'messages.getPeerDialogs',
    {
      peers: [{ _: 'inputDialogPeer', peer: chat }],
    },
    { signal }
  );
  const rows = result?.dialogs;
  if (
    result?._ !== 'messages.peerDialogs' ||
    !Array.isArray(rows) ||
    rows.length !== 1
  ) {
    return;
  }
  const row = rows[0];
  if (
    row?._ !== 'dialog' ||
    !['peerUser', 'peerChat', 'peerChannel'].includes(row.peer?._) ||
    !samePeer(row.peer, peer)
  ) {
    return;
  }
  if (operation === 'draft') {
    return draftEvidence(row.draft);
  }
  // Folder 1 is the archive. Main-list dialogs may omit the optional field.
  if ([undefined, 0, 1].includes(row.folder_id)) {
    return { archived: row.folder_id === 1 };
  }
}

function validCount(entry) {
  const order = entry?.chosen_order;
  return (
    entry?._ === 'reactionCount' &&
    typeof entry.reaction?._ === 'string' &&
    Number.isInteger(entry.count) &&
    entry.count > 0 &&
    (order === undefined || (Number.isInteger(order) && order >= 0))
  );
}

function selection(reactions, request) {
  if (!reactions.results.every(validCount)) {
    return;
  }
  const entries = reactions.results.filter(
    (entry) =>
      entry.reaction._ === 'reactionEmoji' &&
      entry.reaction.emoticon === request.text
  );
  const [entry] = entries;
  if (entries.length > 1) {
    return;
  }
  // chosen_order is optional. Zero is the first selection.
  return entry?.chosen_order !== undefined;
}
function reactionEvidence(row, request, availableFree) {
  const reactions = row.reactions;
  if (reactions === undefined) {
    return {
      chosen: false,
      availableFree,
      actor: request.account,
      reaction: request.text,
    };
  }
  if (
    reactions?._ !== 'messageReactions' ||
    reactions.min !== false ||
    reactions.reactions_as_tags !== false ||
    !Array.isArray(reactions.results)
  ) {
    return;
  }
  const chosen = selection(reactions, request);
  if (chosen === undefined) {
    return;
  }
  return {
    actor: request.account,
    reaction: request.text,
    chosen,
    availableFree,
  };
}

function validID(id) {
  return Number.isInteger(id) && serverMessageId(id);
}

const decimal = (id) => id?.toString();

function sameOriginal(header, peer) {
  const original = header.reply_to_peer_id;
  return (
    original === undefined ||
    (['peerUser', 'peerChat', 'peerChannel'].includes(original?._) &&
      samePeer(original, peer))
  );
}

function scope(row, peer) {
  const header = row.reply_to;
  if (header === undefined) {
    return {};
  }
  if (
    header?._ !== 'messageReplyHeader' ||
    header.reply_to_scheduled ||
    (header.reply_to_msg_id !== undefined &&
      !validID(header.reply_to_msg_id)) ||
    !sameOriginal(header, peer)
  ) {
    return;
  }
  const root =
    header.reply_to_top_id ??
    (header.forum_topic ? header.reply_to_msg_id : undefined);
  if (
    (root !== undefined && !validID(root)) ||
    (header.forum_topic && root === undefined)
  ) {
    return;
  }
  return { topic: decimal(root), replyTo: decimal(header.reply_to_msg_id) };
}

function messageEvidence(request, row, peer, observation) {
  const fields = scope(row, peer);
  if (!fields || fields.topic !== request.topic) {
    return;
  }
  if (request.operation === 'inspect') {
    return {};
  }
  if (isPin(request.operation)) {
    return typeof row.pinned === 'boolean' ? { pinned: row.pinned } : undefined;
  }
  if (isReaction(request.operation)) {
    return reactionEvidence(row, request, observation.availableFree === true);
  }
  return textEvidence(row, request, fields);
}

function fromAccount(row, request) {
  return (
    row.out === true &&
    row.from_id?._ === 'peerUser' &&
    samePeer(row.from_id, { _: 'peerUser', user_id: request.account })
  );
}

function textEvidence(row, request, fields) {
  if (!fromAccount(row, request) || row.message !== request.text) {
    return;
  }
  const content = { sender: request.account, text: row.message };
  if (request.operation === 'reply') {
    return { ...content, replyTo: fields.replyTo, replyPeer: request.peer };
  }
  if (
    request.operation === 'send' &&
    row.reply_to &&
    !(row.reply_to.forum_topic && fields.replyTo === request.topic)
  ) {
    return;
  }
  return content;
}

// A partial page or an inexact count cannot prove a unique match.
async function search(client, chat, peer, request, signal) {
  const page = await client.invoke(
    'messages.search',
    {
      peer: chat,
      q: request.text,
      filter: { _: 'inputMessagesFilterEmpty' },
      ...(request.topic && { top_msg_id: Number(request.topic) }),
      min_date: 0,
      max_date: 0,
      offset_id: 0,
      add_offset: 0,
      limit: 100,
      max_id: 0,
      min_id: 0,
      hash: 0n,
    },
    { signal }
  );
  const rows = page?.messages;
  if (!Array.isArray(rows) || rows.length > 100 || page.inexact) {
    return;
  }
  if (
    page._ !== 'messages.messages' &&
    (!['messages.messagesSlice', 'messages.channelMessages'].includes(page._) ||
      page.count !== rows.length)
  ) {
    return;
  }
  return uniqueMatch(rows, peer, request);
}

function uniqueMatch(rows, peer, request) {
  let match;
  for (const row of rows) {
    if (!validID(row?.id) || !matchesMessage(row, peer, row.id)) {
      return;
    }
    const fields = scope(row, peer);
    if (
      !fields ||
      (request.topic !== undefined && fields.topic !== request.topic)
    ) {
      return;
    }
    if (row._ === 'message' && row.message === request.text) {
      if (match || fields.topic !== request.topic) {
        return;
      }
      match = row;
    }
  }
  if (match) {
    return {
      message: String(match.id),
      text: match.message,
      complete: true,
      exactMatches: 1,
    };
  }
}

// Ask for the one ID between two exclusive bounds. A message lookup
// alone would not prove membership in this particular reply thread.
async function thread(client, chat, peer, request, signal) {
  const id = Number(request.message);
  const page = await client.invoke(
    'messages.getReplies',
    {
      peer: chat,
      msg_id: Number(request.topic),
      offset_id: 0,
      offset_date: 0,
      add_offset: 0,
      limit: 1,
      max_id: serverMessageId(id + 1) ? id + 1 : 0,
      min_id: id - 1,
      hash: 0n,
    },
    { signal }
  );
  if (
    ![
      'messages.messages',
      'messages.messagesSlice',
      'messages.channelMessages',
    ].includes(page?._) ||
    !Array.isArray(page.messages) ||
    page.messages.length !== 1
  ) {
    return;
  }
  const [row] = page.messages;
  if (row?._ !== 'message' || !matchesMessage(row, peer, id)) {
    return;
  }
  const fields = scope(row, peer);
  if (fields && (fields.topic ?? fields.replyTo) === request.topic) {
    return { message: String(row.id) };
  }
}

async function scheduled(client, chat, peer, request, signal) {
  const id = Number(request.message);
  const result = await client.invoke(
    'messages.getScheduledMessages',
    { peer: chat, id: [id] },
    { signal }
  );
  const rows = result?.messages;
  if (
    result?._ !== 'messages.messages' ||
    !Array.isArray(rows) ||
    rows.length !== 1
  ) {
    return;
  }
  const [row] = rows;
  const fields = row && scope(row, peer);
  if (
    row?._ === 'message' &&
    matchesMessage(row, peer, id) &&
    fromAccount(row, request) &&
    validSchedule(row.date) &&
    fields &&
    fields.topic === request.topic
  ) {
    return { message: request.message, scheduledAt: row.date };
  }
}

async function evidence(client, chat, peer, request, signal, observation) {
  if (isDialog(request.operation)) {
    return dialogEvidence(client, chat, peer, signal, request.operation);
  }
  if (request.operation === 'schedule') {
    return scheduled(client, chat, peer, request, signal);
  }
  if (request.operation === 'search') {
    return search(client, chat, peer, request, signal);
  }
  if (request.operation === 'thread') {
    return thread(client, chat, peer, request, signal);
  }
  const sent = observation.sent;
  const message = ['send', 'reply'].includes(request.operation)
    ? sent?.key === request.key && sent.message
    : request.message;
  if (!positive(message) || !serverMessageId(Number(message))) {
    return;
  }
  const row = await readMessage(client, chat, peer, Number(message), signal);
  if (row._ === 'message') {
    const fields = messageEvidence(request, row, peer, observation);
    if (fields) {
      return { message, ...fields };
    }
  }
}

// This verifier has no mutation path. The host still owns consent, browser
// identity, control selection and correlation of newly allocated message IDs.
export async function readWebEvidence(client, input, signal, hints = {}) {
  const request = { ...input };
  const observation = {
    sent: hints.sent && { ...hints.sent },
    availableFree: hints.availableFree,
  };
  signal.throwIfAborted();
  if (webProblem(request)) {
    return;
  }
  const me = await client.getMe({ signal });
  signal.throwIfAborted();
  if (
    me?._ !== 'user' ||
    me.self !== true ||
    me.bot !== false ||
    me.deleted !== false ||
    String(me.id) !== request.account
  ) {
    return;
  }
  const chat = await resolve(client, request.peer, me, signal);
  signal.throwIfAborted();
  const fields = await evidence(
    client,
    chat,
    identity(chat, me),
    request,
    signal,
    observation
  );
  signal.throwIfAborted();
  if (fields) {
    const { account, key, peer, topic } = request;
    return {
      account,
      key,
      peer,
      topic,
      source: 'server',
      pending: false,
      ...fields,
    };
  }
}
