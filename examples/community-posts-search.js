import { channelDialogId } from '../src/telegram-id.js';
import { messageId } from './community-posts-state.js';

function searchPage(messages, channelId) {
  if (!Array.isArray(messages) || messages.length > 100) {
    throw new RangeError('Invalid community search page');
  }
  if (
    channelId !== undefined &&
    messages.some((row) => channelDialogId(row.peer_id) !== channelId)
  ) {
    throw new TypeError('Unexpected community search channel');
  }
  return messages
    .map((message) => ({
      id: message.id ?? message.message_id,
      text: message.message ?? message.text,
      date: message.date,
    }))
    .filter((message) => messageId(message.id));
}

function searchOffset(valid, offset) {
  const next = Math.min(...valid.map((message) => message.id));
  return Number.isFinite(next) && next < (offset || Infinity)
    ? next
    : undefined;
}

function uniqueMatch(candidate, matching) {
  for (const message of matching) {
    if (candidate && candidate.id !== message.id) {
      return null;
    }
    candidate = message;
  }
  return candidate;
}

/** Finite account search; the Bot API has no public channel search method. */
export async function findCommunityPost(
  account,
  channel,
  username,
  options = {}
) {
  const {
    channelId,
    maxPages = 10,
    unique = false,
    matches = () => true,
    ...request
  } = options;
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 100) {
    throw new RangeError('Invalid community search page limit');
  }
  let offset = 0,
    candidate;
  const suffix = `\n\n@${username}`;
  for (let page = 0; page < maxPages; page++) {
    request.signal?.throwIfAborted();
    const messages = await account.searchMessages(channel, `@${username}`, {
      ...request,
      limit: 100,
      offset_id: offset,
    });
    const valid = searchPage(messages, channelId);
    const matching = valid
      .filter(
        (message) =>
          typeof message.text === 'string' &&
          message.text.endsWith(suffix) &&
          matches(message)
      )
      .sort((a, b) => b.id - a.id);
    if (!unique && matching.length) {
      return matching[0];
    }
    candidate = uniqueMatch(candidate, matching);
    if (candidate === null) {
      return;
    }
    if (messages.length < 100) {
      return candidate;
    }
    const next = searchOffset(valid, offset);
    if (next === undefined) {
      return;
    }
    offset = next;
  }
  throw new RangeError('Community search page limit exceeded');
}
