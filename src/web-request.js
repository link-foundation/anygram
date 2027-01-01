import {
  serverMessageId,
  validIntentSize,
  validReactionSize,
  validTextSize,
} from './portable.js';

import { dialogKind, identifier, positive } from './telegram-id.js';

export const webOperations = Object.freeze([
  'dialogs',
  'draft',
  'schedule',
  'thread',
  'inspect',
  'archive',
  'unarchive',
  'search',
  'edit',
  'send',
  'reply',
  'pin',
  'unpin',
  'reaction',
  'unreact',
]);

export const webRead = (operation) =>
  ['dialogs', 'inspect', 'thread', 'schedule', 'search'].includes(operation);

export const validSchedule = (date) =>
  Number.isInteger(date) && date > 0 && date <= 0x7fffffff;

export const validWebTopic = (topic) =>
  topic === undefined || (positive(topic) && serverMessageId(Number(topic)));

export const matchesQueue = (request, item) =>
  request.operation === 'schedule'
    ? validSchedule(item.scheduledAt)
    : item.scheduledAt === undefined;

export const isArchive = (operation) =>
  operation === 'archive' || operation === 'unarchive';

export const isDialog = (operation) =>
  operation === 'dialogs' || operation === 'draft' || isArchive(operation);

export const matchesArchive = (request, item) =>
  item.peer === request.peer &&
  item.topic === undefined &&
  item.message === undefined &&
  (request.operation === 'dialogs'
    ? typeof item.archived === 'boolean'
    : item.archived === (request.operation === 'archive'));

export const isPin = (operation) =>
  operation === 'pin' || operation === 'unpin';

export const isReaction = (operation) =>
  operation === 'reaction' || operation === 'unreact';

const wellFormed = (value) =>
  typeof value === 'string' && !/\p{Surrogate}/u.test(value);

export function matchesMessage(request, item) {
  if (request.operation === 'thread') {
    return item.topic === request.topic && item.message === request.message;
  }
  if (isReaction(request.operation)) {
    return (
      item.message === request.message &&
      item.reaction === request.text &&
      item.chosen === (request.operation === 'reaction')
    );
  }
  if (isPin(request.operation)) {
    return (
      item.message === request.message &&
      item.pinned === (request.operation === 'pin')
    );
  }
  if (request.operation === 'reply') {
    return item.replyTo === request.message && item.message !== request.message;
  }
  return ['search', 'send'].includes(request.operation)
    ? item.replyTo === undefined
    : item.message === request.message;
}

// Validate the same shape before starting a helper and at the mounted route.
export function webProblem(r) {
  if (!['a', 'k'].includes(r?.client) || !webOperations.includes(r.operation)) {
    return 'unsupported-operation';
  }
  if (
    !positive(r.account) ||
    dialogKind(r.account) !== 'user' ||
    !identifier(r.peer) ||
    !dialogKind(r.peer) ||
    !validWebTopic(r.topic)
  ) {
    return 'invalid-target';
  }
  if (!wellFormed(r.key) || !validIntentSize(r.key.length)) {
    return 'missing-intent';
  }

  return isDialog(r.operation) ? dialogProblem(r) : contentProblem(r);
}

function dialogProblem(r) {
  if (r.operation === 'draft') {
    return draftProblem(r);
  }
  if (
    r.topic !== undefined ||
    r.message !== undefined ||
    r.text !== undefined
  ) {
    return 'invalid-target';
  }
  if (r.operation === 'dialogs') {
    return inspectionProblem(r);
  }
  return r.write === true ? undefined : 'write-consent';
}

function contentProblem(r) {
  if (
    ['search', 'send'].includes(r.operation)
      ? r.message !== undefined
      : !positive(r.message) || !serverMessageId(Number(r.message))
  ) {
    return 'invalid-message';
  }
  if (r.operation === 'search') {
    return searchProblem(r);
  }
  if (isReaction(r.operation)) {
    return reactionProblem(r);
  }
  if (isPin(r.operation)) {
    return r.write === true && r.text === undefined
      ? undefined
      : 'write-consent';
  }
  if (webRead(r.operation)) {
    return inspectionProblem(r);
  }
  if (
    r.write !== true ||
    !wellFormed(r.text) ||
    !validTextSize(r.text.length)
  ) {
    return 'write-consent';
  }
}

function inspectionProblem(r) {
  if (r.operation === 'thread' && !(Number(r.topic) < Number(r.message))) {
    return 'invalid-thread';
  }
  if ((r.write !== undefined && r.write !== false) || r.text !== undefined) {
    return 'write-consent';
  }
}

function reactionProblem({ text, write }) {
  if (write !== true) {
    return 'write-consent';
  }
  if (!wellFormed(text) || !validReactionSize(text.length)) {
    return 'invalid-reaction';
  }
}

function searchProblem(r) {
  return (r.write === undefined || r.write === false) &&
    wellFormed(r.text) &&
    validTextSize(r.text.length)
    ? undefined
    : 'invalid-search';
}

// Return a fresh receipt containing only fields for the requested operation.
export function verifiedResult(request, result) {
  if (result?.key !== request.key) {
    return;
  }
  const { key, state } = result;
  if (state === 'uncertain') {
    return { key, state };
  }
  if (
    !matchesQueue(request, result) ||
    state !== 'verified' ||
    ['account', 'peer', 'topic', 'client', 'operation'].some(
      (field) =>
        Object.hasOwn(result, field) && result[field] !== request[field]
    )
  ) {
    return;
  }
  if (request.operation === 'draft') {
    return draftReceipt(request, result);
  }
  if (isDialog(request.operation)) {
    if (matchesArchive(request, result)) {
      return { key, state, peer: result.peer, archived: result.archived };
    }
    return;
  }
  return messageReceipt(request, result);
}

function draftReceipt(request, result) {
  if (
    result.peer === request.peer &&
    result.message === undefined &&
    result.topic === undefined &&
    validSchedule(result.draftDate)
  ) {
    return {
      key: request.key,
      state: 'verified',
      peer: request.peer,
      draftDate: result.draftDate,
    };
  }
}

function messageReceipt(request, result) {
  const { key, state, message } = result;
  if (
    positive(message) &&
    serverMessageId(Number(message)) &&
    matchesMessage(request, result)
  ) {
    return {
      key,
      state,
      message,
      ...(request.operation === 'schedule' && {
        scheduledAt: result.scheduledAt,
      }),
      ...(request.operation === 'thread' && { topic: request.topic }),
      ...(isReaction(request.operation) && {
        reaction: result.reaction,
        chosen: result.chosen,
      }),
      ...(isPin(request.operation) && { pinned: result.pinned }),
      ...(request.operation === 'reply' && { replyTo: request.message }),
    };
  }
}

function draftProblem(r) {
  if (r.message !== undefined || r.topic !== undefined) {
    return 'invalid-target';
  }
  return r.write === true && wellFormed(r.text) && validTextSize(r.text.length)
    ? undefined
    : 'write-consent';
}
