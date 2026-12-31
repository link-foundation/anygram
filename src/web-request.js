import {
  serverMessageId,
  validIntentSize,
  validReactionSize,
  validTextSize,
} from './portable.js';

import { identifier, positive } from './telegram-id.js';

export const webOperations = Object.freeze([
  'inspect',
  'search',
  'edit',
  'send',
  'reply',
  'pin',
  'unpin',
  'reaction',
  'unreact',
]);

export const isPin = (operation) =>
  operation === 'pin' || operation === 'unpin';

export const isReaction = (operation) =>
  operation === 'reaction' || operation === 'unreact';

export function matchesMessage(request, item) {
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
    !identifier(r.peer) ||
    (r.topic !== undefined && !positive(r.topic))
  ) {
    return 'invalid-target';
  }
  if (typeof r.key !== 'string' || !validIntentSize(r.key.length)) {
    return 'missing-intent';
  }
  return contentProblem(r);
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
  if (
    r.operation === 'inspect'
      ? (r.write !== undefined && r.write !== false) || r.text !== undefined
      : r.write !== true ||
        typeof r.text !== 'string' ||
        !validTextSize(r.text.length)
  ) {
    return 'write-consent';
  }
}

function reactionProblem({ text, write }) {
  if (write !== true) {
    return 'write-consent';
  }
  if (
    typeof text !== 'string' ||
    !validReactionSize(text.length) ||
    /\p{Surrogate}/u.test(text)
  ) {
    return 'invalid-reaction';
  }
}

function searchProblem(r) {
  return (r.write === undefined || r.write === false) &&
    typeof r.text === 'string' &&
    validTextSize(r.text.length) &&
    !/\p{Surrogate}/u.test(r.text)
    ? undefined
    : 'invalid-search';
}
