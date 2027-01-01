import { samePeer } from '../src/account-message-id.js';
import { parseTelegramLink } from '../src/index.js';
import {
  followGroups,
  listGroups,
  readGroup,
  leaveGroup,
} from './follow-groups.js';

function groupInfo({ entity }) {
  return {
    id: String(entity.id),
    markedId: entity._.startsWith('channel')
      ? `-100${entity.id}`
      : String(-BigInt(entity.id)),
    title: entity.title ?? 'Unnamed',
    username: entity.username ?? null,
    type: entity._.startsWith('channel')
      ? entity.megagroup
        ? 'Supergroup'
        : 'Channel'
      : 'Group',
    members: entity.participants_count ?? 0,
    link: entity.username ? `https://t.me/${entity.username}` : null,
  };
}

async function joinedEntity(client, link, options) {
  const target = parseTelegramLink(link);
  if (target.type !== 'invite') {
    return client.getEntity(link, options);
  }
  const invite = await client.checkChatInvite(target.hash, options);
  if (invite._ !== 'chatInviteAlready') {
    throw new Error('Joined private invite membership could not be confirmed');
  }
  return invite.chat;
}

async function join(client, argv, options) {
  const result = await followGroups(client, [argv.link], options);
  if (
    ['joined', 'alreadyMember'].includes(result.outcomes[0]?.status) &&
    (argv.info || argv.messages)
  ) {
    const entity = await joinedEntity(client, argv.link, options);
    if (!samePeer(entity, result.outcomes[0].group)) {
      throw new Error('Group changed before reading details');
    }
    if (argv.info) {
      result.info = entity;
    }
    if (argv.messages) {
      result.messages = await readGroup(client, entity, {
        ...options,
        limit: 10,
      });
    }
  }
  return result;
}

export async function followAction(client, argv, links, signal, onProgress) {
  const command = argv._[0] ?? 'follow';
  const options = { signal };
  if (command === 'list') {
    return (await listGroups(client, options)).map(groupInfo);
  }
  if (command === 'leave') {
    if (/^-?\d+$/.test(argv.group)) {
      await listGroups(client, options);
    }
    await leaveGroup(client, argv.group, options);
    return { left: argv.group };
  }
  if (command === 'join') {
    return join(client, argv, options);
  }
  return followGroups(client, links, {
    ...options,
    onProgress,
    mute: argv.mute,
    archive: argv.archive,
    delay: argv.delay * 1000,
    continueOnFloodWait: argv.skipRateLimit,
  });
}

export function followExitCode(result) {
  return result.stop ||
    result.outcomes?.some(
      (item) =>
        (item.error && item.status !== 'requestSent') ||
        [
          'failed',
          'invalid',
          'inviteRequired',
          'verificationRequired',
        ].includes(item.status)
    )
    ? 1
    : 0;
}

export function followJson(value) {
  return JSON.stringify(
    value,
    (_key, item) => {
      if (typeof item === 'bigint') {
        return String(item);
      }
      if (item instanceof Error) {
        return {
          message: item.message,
          type: item.type,
          retryAfter: item.retryAfter,
        };
      }
      return item;
    },
    2
  );
}

// Legacy follow emits these nine arrays after its progress log.
function legacyBatch({ outcomes }) {
  const data = {
    joined: [],
    alreadyMember: [],
    requestSent: [],
    failed: [],
    invalid: [],
    muted: [],
    alreadyMuted: [],
    archived: [],
    alreadyArchived: [],
  };
  for (const { link, status, settings, error, phase } of outcomes) {
    if (
      ['joined', 'alreadyMember', 'requestSent', 'invalid'].includes(status)
    ) {
      data[status].push(link);
    }
    if (
      !['requestSent', 'invalid'].includes(status) &&
      (error || !['joined', 'alreadyMember'].includes(status))
    ) {
      data.failed.push({
        link,
        error:
          error?.type === 'INVITE_HASH_EXPIRED'
            ? 'Invite link expired'
            : phase
              ? `${phase} failed`
              : status,
      });
    }
    if (settings.mute === 'applied') {
      data.muted.push(link);
    }
    if (settings.mute === 'unchanged') {
      data.alreadyMuted.push(link);
    }
    if (settings.archive === 'applied') {
      data.archived.push(link);
    }
    if (settings.archive === 'unchanged') {
      data.alreadyArchived.push(link);
    }
  }
  return data;
}

export function followOutput(result, argv, legacyJson = false) {
  if (legacyJson && argv.json && (argv._[0] ?? 'follow') === 'follow') {
    return `${followJson(legacyBatch(result))}\n`;
  }
  if (argv.json || argv.verbose) {
    return `${followJson(result)}\n`;
  }
  if (Array.isArray(result)) {
    return `${result
      .map((group) => `[${group.type}] ${group.title} (${group.markedId})`)
      .join('\n')}\n`;
  }
  if (result.left) {
    return `Left ${result.left}\n`;
  }
  const lines = result.outcomes.map((item) => {
    const failed = item.error && item.phase && item.status !== 'requestSent';
    return `${item.link}: ${item.status}${failed ? ` (${item.phase} failed)` : ''}`;
  });
  if (result.info) {
    lines.push(`Group: ${result.info.title} (${result.info.id})`);
  }
  if (result.messages) {
    lines.push(
      ...result.messages.map((item) => `${item.id}: ${item.message ?? ''}`)
    );
  }
  if (result.stop) {
    lines.push(`Stopped: ${result.stop.type}`);
  }
  return `${lines.join('\n')}\n`;
}
