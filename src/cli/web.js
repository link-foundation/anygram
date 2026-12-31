import { identifier, positive } from '../telegram-id.js';
import {
  webProblem,
  matchesMessage,
  webOperations,
  isPin,
  isReaction,
} from '../web-request.js';
import { serverMessageId } from '../portable.js';
import { execFile } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { requireOption } from './options.js';

export function webRequest(profile, o) {
  const client = profile.backend.slice(-1);
  requireOption(profile.role === 'user' && o.backend === profile.backend);
  requireOption(webOperations.includes(o.command));
  requireOption(
    o.command !== 'search' || (!o.message && !o.write && !o.confirm)
  );
  requireOption(!isPin(o.command) || o.text === undefined);
  requireOption(positive(profile.identity) && identifier(o.chat));
  requireOption(/^[a-zA-Z0-9_-]{1,128}$/.test(o.key ?? ''));
  requireOption(o.topic === undefined || /^[1-9]\d{0,9}$/.test(o.topic));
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
export function runHelper(path, request, signal) {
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
        env: { PATH: process.env.PATH },
        killSignal: 'SIGKILL',
      },
      (error, stdout) => {
        if (!error) {
          try {
            const { version, result } = JSON.parse(stdout);
            if (version === 1 && result.key === request.key) {
              const { key, state, message } = result;
              if (state === 'uncertain') {
                resolve({ key, state });
                return;
              }
              if (
                state === 'verified' &&
                typeof message === 'string' &&
                /^[1-9]\d{0,18}$/.test(message) &&
                serverMessageId(Number(message)) &&
                matchesMessage(request, result)
              ) {
                resolve({
                  key,
                  state,
                  message,
                  ...(isReaction(request.operation) && {
                    reaction: result.reaction,
                    chosen: result.chosen,
                  }),
                  ...(isPin(request.operation) && { pinned: result.pinned }),
                  ...(request.operation === 'reply' && {
                    replyTo: request.message,
                  }),
                });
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
