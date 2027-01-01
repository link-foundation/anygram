import { parseUniqueJson } from '../json.js';
import { identifier, positive } from '../telegram-id.js';
import {
  webRead,
  webProblem,
  validWebTopic,
  verifiedResult,
  isDialog,
  webOperations,
  isPin,
} from '../web-request.js';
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
    !isDialog(o.command) ||
      (o.topic === undefined &&
        o.message === undefined &&
        (o.command === 'draft' || o.text === undefined))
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
            if (version === 1) {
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
