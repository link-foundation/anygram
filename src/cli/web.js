import { parseUniqueJson } from '../json.js';
import { identifier, positive } from '../telegram-id.js';
import {
  webRead,
  webProblem,
  validWebTopic,
  matchesMessage,
  isArchive,
  matchesQueue,
  matchesArchive,
  webOperations,
  isPin,
  isReaction,
} from '../web-request.js';
import { serverMessageId } from '../portable.js';
import { execFile } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { requireOption } from './options.js';

function checkReadOptions(o) {
  if (webRead(o.command)) {
    requireOption(!o.write && !o.confirm);
    requireOption(o.command === 'search' ? !o.message : o.text === undefined);
    requireOption(o.command !== 'thread' || Number(o.topic) < o.message);
  }
}

export function webRequest(profile, o) {
  const client = profile.backend.slice(-1);
  requireOption(profile.role === 'user' && o.backend === profile.backend);
  requireOption(webOperations.includes(o.command));
  checkReadOptions(o);
  requireOption(
    !isArchive(o.command) ||
      (o.topic === undefined && o.message === undefined && o.text === undefined)
  );
  requireOption(!isPin(o.command) || o.text === undefined);
  requireOption(positive(profile.identity) && identifier(o.chat));
  requireOption(/^[a-zA-Z0-9_-]{1,128}$/.test(o.key ?? ''));
  requireOption(validWebTopic(o.topic));
  return {
    client,
    account: profile.identity,
    operation: o.command,
    peer: o.chat,
    topic: o.topic,
    key: o.key,
    ...(o.message && { message: String(o.message) }),
    ...(o.mutation && { write: o.write === true }),
    ...(o.text !== undefined && { text: o.text }),
  };
}

// No shell, arguments or inherited Telegram API credentials. A lost child
// response leaves the intent unresolved and must never select a second route.
export function runHelper(path, input, signal) {
  const request = { ...input };
  requireOption(!webProblem(request));
  requireOption(typeof path === 'string' && isAbsolute(path));
  const body = JSON.stringify({ version: 1, request });
  requireOption(Buffer.byteLength(body) <= 65536);
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = execFile(
      path,
      [],
      {
        signal,
        maxBuffer: 4096,
        encoding: 'buffer',
        env: { PATH: process.env.PATH },
        killSignal: 'SIGKILL',
      },
      (error, stdout) => {
        if (!error) {
          try {
            const { version, result } = parseUniqueJson(stdout);
            if (version === 1 && result.key === request.key) {
              const receipt = verifiedResult(request, result);
              if (receipt) {
                resolve(receipt);
                return;
              }
            }
          } catch {
            /* Keep malformed output private. */
          }
        }
        reject(new Error('Unknown browser result'));
      }
    );
    child.stdin.on('error', () => {
      child.kill('SIGKILL');
    });
    child.stdin.end(body);
  });
}

function verifiedResult(request, result) {
  const { key, state, message } = result;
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
  if (isArchive(request.operation)) {
    if (matchesArchive(request, result)) {
      return { key, state, peer: result.peer, archived: result.archived };
    }
    return;
  }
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
