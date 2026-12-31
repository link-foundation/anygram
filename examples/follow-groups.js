import { parseTelegramLink, TelegramError } from '../src/index.js';
import { samePeer } from '../src/account-message-id.js';
import { setTimeout as pause } from 'node:timers/promises';

const groupKey = (entity) =>
  `${entity._.replace(/Forbidden$/, '')}:${entity.id}`;
const isGroup = (entity) =>
  ['channel', 'chat'].includes(entity?._) &&
  !entity.left &&
  !entity.deactivated;
const notificationMuted = (settings, now) =>
  settings.mute_until === -1 || settings.mute_until > now;

/** Full dialog scan; iterator request limits fail explicitly instead of truncating membership. */
export async function listGroups(client, options) {
  const groups = [];
  for await (const entry of client.iterDialogs(options)) {
    if (isGroup(entry.entity)) {
      groups.push(entry);
    }
  }
  return groups;
}

function addGroup(index, entry, username) {
  index.set(groupKey(entry.entity), entry);
  for (const name of [
    username,
    entry.entity.username,
    ...(entry.entity.usernames ?? [])
      .filter((item) => item.active)
      .map((item) => item.username),
  ]) {
    if (name) {
      index.set(`@${name.toLowerCase()}`, entry);
    }
  }
  return entry;
}

function validateBatch(links, options) {
  if (!Array.isArray(links) || links.length > 1000) {
    throw new RangeError('A follow batch accepts at most 1000 links');
  }
  if (
    options.onProgress !== undefined &&
    typeof options.onProgress !== 'function'
  ) {
    throw new TypeError('Invalid progress callback');
  }
  for (const key of ['mute', 'archive', 'continueOnFloodWait']) {
    if (options[key] !== undefined && typeof options[key] !== 'boolean') {
      throw new TypeError(`Invalid ${key} option`);
    }
  }
  if (
    options.delay !== undefined &&
    (!Number.isFinite(options.delay) ||
      options.delay < 0 ||
      options.delay > 3600000)
  ) {
    throw new RangeError('Follow delay must be from 0 to 3600000 milliseconds');
  }
  const now = (options.now ?? (() => Math.floor(Date.now() / 1000)))();
  if (!Number.isSafeInteger(now) || now < 0) {
    throw new TypeError('Invalid follow clock');
  }
  return now;
}

function acceptJoin(result, outcome) {
  if (result?._ === 'messages.chatInviteJoinResultWebView') {
    outcome.status = 'verificationRequired';
    outcome.verification = result;
    return false;
  }
  if (
    ![
      'messages.chatInviteJoinResultOk',
      'updates',
      'updatesCombined',
      'updatesTooLong',
    ].includes(result?._)
  ) {
    throw new TypeError('Invalid join result');
  }
  outcome.joinAccepted = true;
  return result._ === 'messages.chatInviteJoinResultOk'
    ? (result.updates ?? {})
    : result;
}

async function joinOnce(client, peer, outcome, options) {
  try {
    return acceptJoin(await client.joinChat(peer, options), outcome);
  } catch (error) {
    if (TelegramError.from(error).type !== 'USER_ALREADY_PARTICIPANT') {
      throw error;
    }
    outcome.status = 'alreadyMember';
    return {};
  }
}

async function confirmedInvite(client, hash, options) {
  const info = await client.checkChatInvite(hash, options);
  if (info._ !== 'chatInviteAlready' || !isGroup(info.chat)) {
    throw new TelegramError('Joined invite membership could not be confirmed', {
      type: 'JOIN_MEMBERSHIP_UNCONFIRMED',
    });
  }
  return info.chat;
}

async function inviteEntry(client, target, outcome, options, index) {
  const info = await client.checkChatInvite(target.hash, options);
  if (
    !['chatInviteAlready', 'chatInvitePeek', 'chatInvite'].includes(info?._)
  ) {
    throw new TypeError('Invalid invite preflight result');
  }
  let entity;
  if (info._ === 'chatInviteAlready') {
    entity = info.chat;
    outcome.status = 'alreadyMember';
  } else {
    outcome.phase = 'join';
    if (
      !(await joinOnce(
        client,
        `tg://join?invite=${target.hash}`,
        outcome,
        options
      ))
    ) {
      return undefined;
    }
    outcome.phase = 'confirmInvite';
    entity = await confirmedInvite(client, target.hash, options);
    if (info._ === 'chatInvitePeek' && !samePeer(info.chat, entity)) {
      throw new TelegramError('Invite destination changed', {
        type: 'JOIN_MEMBERSHIP_UNCONFIRMED',
      });
    }
    if (outcome.status !== 'alreadyMember') {
      outcome.status = 'joined';
    }
  }
  if (!isGroup(entity)) {
    outcome.status = 'failed';
    throw new TypeError('Invite does not identify a group');
  }
  const existing = index.get(groupKey(entity));
  if (existing) {
    return existing;
  }
  return addGroup(index, {
    entity,
    inputPeer: await client.resolvePeer(entity, options),
    dialog: {},
  });
}

async function publicEntry(client, target, outcome, options, index) {
  const existing = index.get(`@${target.username}`);
  if (existing) {
    outcome.status = 'alreadyMember';
    return existing;
  }
  const inputPeer = await client.resolvePeer(`@${target.username}`, options);
  if (inputPeer._ !== 'inputPeerChannel') {
    throw new TypeError('Public destination is not a channel or supergroup');
  }
  const known = index.get(`channel:${inputPeer.channel_id}`);
  if (known) {
    outcome.status = 'alreadyMember';
    return addGroup(index, known, target.username);
  }
  outcome.phase = 'join';
  const updates = await joinOnce(client, inputPeer, outcome, options);
  if (!updates) {
    return undefined;
  }
  let entity = {
    _: 'channel',
    id: inputPeer.channel_id,
    username: target.username,
  };
  if (outcome.status !== 'alreadyMember') {
    outcome.phase = 'confirmJoin';
    options.signal?.throwIfAborted();
    const match = changedGroup(updates, inputPeer);
    if (!isGroup(match) || match.min) {
      const entry = await currentDialog(client, inputPeer, options);
      if (!entry) {
        throw new TelegramError(
          'Joined channel membership could not be confirmed',
          { type: 'JOIN_MEMBERSHIP_UNCONFIRMED' }
        );
      }
      outcome.status = 'joined';
      return addGroup(index, entry, target.username);
    }
    entity = match;
    outcome.status = 'joined';
  }
  return addGroup(index, { entity, inputPeer, dialog: {} }, target.username);
}

function changedGroup(result, peer) {
  if (!['updates', 'updatesCombined'].includes(result?._)) {
    return undefined;
  }
  const matches = result.chats?.filter((item) => samePeer(item, peer));
  return matches?.length === 1 ? matches[0] : undefined;
}

async function currentDialog(client, peer, options) {
  for await (const entry of client.iterDialogs({
    ...options.dialogOptions,
    signal: options.signal,
  })) {
    if (isGroup(entry.entity) && samePeer(entry.entity, peer)) {
      return entry;
    }
  }
  return undefined;
}

function membership(client, target, outcome, options, index) {
  outcome.phase = 'membership';
  if (target.type === 'invite') {
    return inviteEntry(client, target, outcome, options, index);
  }
  if (target.type === 'public') {
    return publicEntry(client, target, outcome, options, index);
  }
  if (target.type === 'privateMessage') {
    const entry = index.get(`channel:${target.channelId}`);
    outcome.status = entry ? 'alreadyMember' : 'inviteRequired';
    return entry;
  }
  outcome.status = 'invalid';
  return undefined;
}

async function applySettings(client, entry, outcome, options, now) {
  if (options.mute) {
    outcome.phase = 'getNotifySettings';
    outcome.settings.mute = 'failed';
    const current = await client.getNotifySettings(entry.inputPeer, options);
    if (current?._ !== 'peerNotifySettings') {
      throw new TypeError('Invalid notification settings');
    }
    outcome.settings.mute = notificationMuted(current, now)
      ? 'unchanged'
      : 'pending';
    if (outcome.settings.mute === 'pending') {
      outcome.phase = 'mute';
      outcome.settings.mute = 'failed';
      options.signal?.throwIfAborted();
      const muted = await client.muteChat(entry.inputPeer, {
        signal: options.signal,
        showPreviews: false,
        silent: true,
      });
      if (muted !== true) {
        throw new TelegramError('Mute did not succeed', {
          type: 'MUTE_UNCONFIRMED',
        });
      }
      outcome.settings.mute = 'applied';
    }
  }
  if (options.archive) {
    await applyArchive(client, entry, outcome, options);
  }
  delete outcome.phase;
}

async function applyArchive(client, entry, outcome, options) {
  outcome.settings.archive =
    entry.dialog.folder_id === 1 ? 'unchanged' : 'failed';
  if (outcome.settings.archive === 'failed') {
    outcome.phase = 'archive';
    options.signal?.throwIfAborted();
    const result = await client.archiveChat(entry.inputPeer, {
      signal: options.signal,
    });
    const folders =
      result?._ === 'updateShort' ? [result.update] : result?.updates;
    const changed = folders
      ?.filter((update) => update._ === 'updateFolderPeers')
      .flatMap((update) => update.folder_peers)
      .filter((folder) => samePeer(folder.peer, entry.inputPeer));
    if (changed?.at(-1)?.folder_id !== 1) {
      const fresh = await currentDialog(client, entry.inputPeer, options);
      if (fresh?.dialog.folder_id !== 1) {
        throw new TelegramError('Archive could not be confirmed', {
          type: 'ARCHIVE_UNCONFIRMED',
        });
      }
    }
    outcome.settings.archive = 'applied';
    entry.dialog.folder_id = 1;
  }
}

function recordFailure(outcome, error, options) {
  options.signal?.throwIfAborted();
  outcome.error = TelegramError.from(error);
  if (
    outcome.phase === 'join' &&
    outcome.error.type === 'INVITE_REQUEST_SENT'
  ) {
    outcome.status = 'requestSent';
  }
  if (
    outcome.error.type === 'CHANNELS_TOO_MUCH' ||
    (/^FLOOD(?:_PREMIUM)?_WAIT_/.test(outcome.error.type) &&
      !options.continueOnFloodWait)
  ) {
    return { type: outcome.error.type, retryAfter: outcome.error.retryAfter };
  }
  return undefined;
}

async function pace(index, { delay, signal }) {
  signal?.throwIfAborted();
  if (index && delay) {
    try {
      await pause(delay, undefined, { signal });
    } catch (error) {
      signal?.throwIfAborted();
      throw error;
    }
  }
  signal?.throwIfAborted();
}

/** One attempt per side effect; callers own any durable resumption or later retries. */
export async function followGroups(client, links, input = {}) {
  const options = { ...input };
  const now = validateBatch(links, options);
  links = [...links];
  options.signal?.throwIfAborted();
  const index = new Map();
  const outcomes = [];
  if (links.length === 0) {
    return { outcomes };
  }
  for (const entry of await listGroups(client, {
    ...options.dialogOptions,
    signal: options.signal,
  })) {
    addGroup(index, entry);
  }
  for (const link of links) {
    await pace(outcomes.length, options);
    const outcome = {
      link,
      status: 'failed',
      settings: { mute: 'notRequested', archive: 'notRequested' },
    };
    outcomes.push(outcome);
    let stop;
    try {
      const target = parseTelegramLink(link);
      const entry = await membership(client, target, outcome, options, index);
      options.signal?.throwIfAborted();
      if (entry) {
        outcome.group = { _: entry.entity._, id: String(entry.entity.id) };
        await applySettings(client, entry, outcome, options, now);
      }
    } catch (error) {
      if (!outcome.phase) {
        outcome.status = 'invalid';
        outcome.error = error;
      } else {
        stop = recordFailure(outcome, error, options);
      }
    }
    await options.onProgress?.({
      completed: outcomes.length,
      total: links.length,
      status: outcome.status,
      ...(outcome.error &&
        outcome.status !== 'requestSent' && { failed: true }),
    });
    options.signal?.throwIfAborted();
    if (stop) {
      return { outcomes, stop: { ...stop, index: outcomes.length - 1 } };
    }
  }
  return { outcomes };
}

/** Read existing history; a private message link does not authorize membership. */
export async function readGroup(
  client,
  identifier,
  { limit = 10, ...options } = {}
) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new RangeError('Recent group history limit must be from 1 to 100');
  }
  return await client.getMessages(identifier, { ...options, limit });
}

export async function leaveGroup(client, identifier, options) {
  let peer = identifier;
  if (typeof identifier === 'string' && !/^-?\d+$/.test(identifier)) {
    const target = parseTelegramLink(identifier);
    if (target.type === 'invite') {
      peer = await confirmedInvite(client, target.hash, options);
    }
  }
  const input = await client.resolvePeer(peer, options);
  const result = await client.leaveChat(input, options);
  if (changedGroup(result, input)?.left !== true) {
    throw new TelegramError(
      'Leave could not be confirmed. Check membership before retrying.',
      { type: 'LEAVE_UNCONFIRMED' }
    );
  }
  return result;
}
