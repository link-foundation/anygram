// Keep the application's controller, output writers and export progress links.
// Build one instance per authenticated user in the application's account scope.
import { writeFile, realpath, rmdir } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { Api } from '../src/index.js';
import { normalize } from '../src/operations.js';
import { accountMessageId, samePeer } from '../src/account-message-id.js';
import { positive } from '../src/telegram-id.js';
import { exact, inputPeer, requireMatch } from './meta-account.mjs';
import { destination } from './telegram-export.mjs';

function checkPage(request, page) {
  if (request.className === 'channels.GetFullChannel') {
    requireMatch(exact(page.fullChat.id) === exact(request.channel.channelId));
    return;
  }
  requireMatch(
    request.className === 'messages.GetHistory' && request.limit === 100
  );
  requireMatch(
    Array.isArray(page.messages) && page.messages.length <= request.limit
  );
  const seen = new Set();
  for (const message of page.messages) {
    if (message.className === 'MessageEmpty') {
      continue;
    }
    requireMatch(['Message', 'MessageService'].includes(message.className));
    const id = accountMessageId(message.id);
    requireMatch(!seen.has(id) && samePeer(request.peer, message.peerId));
    seen.add(id);
  }
}

async function* checkedBytes(stream, size, permit) {
  let total = 0;
  for await (const bytes of stream) {
    await permit();
    requireMatch(bytes instanceof Uint8Array && bytes.length <= size - total);
    total += bytes.length;
    yield bytes;
  }
  requireMatch(total === size);
}

// A migrated group can be read between a channel page and its downloads.
// Remember only the last page per peer, and recheck every matching grant.
function rememberMedia(job, chat, messages) {
  const files = [];
  for (const { media } of messages) {
    const file = media?.document ?? media?.photo;
    if (file?.id !== undefined) {
      files.push(file);
    }
  }
  job.pages.set(chat, files);
}

function exportClient(host, transport, job, permit) {
  return {
    async invoke(request) {
      requireMatch(
        ['messages.GetHistory', 'channels.GetFullChannel'].includes(
          request.className
        )
      );
      const peer = request.peer ?? request.channel;
      const chat = job.peers.get(peer);
      requireMatch(chat !== undefined);
      await permit('history', chat);
      const page = await transport.invoke(request);
      await permit('history', chat);
      checkPage(request, page);
      if (request.className === 'messages.GetHistory') {
        rememberMedia(job, chat, page.messages);
      }
      return page;
    },
    async downloadFile(location, { dcId, fileSize, outputFile }) {
      const name = relative(job.folder, outputFile);
      requireMatch(
        !isAbsolute(name) &&
          !name.startsWith(`..${sep}`) &&
          name.endsWith('.part')
      );
      const size = Number(fileSize);
      requireMatch(
        Number.isSafeInteger(size) && size > 0 && size <= job.maxBytes
      );
      const sources = [...job.pages].filter(([, files]) =>
        files.some(
          (file) =>
            exact(file.id) === exact(location.id) &&
            exact(file.accessHash) === exact(location.accessHash) &&
            file.dcId === dcId
        )
      );
      requireMatch(sources.length > 0);
      const allow = async () => {
        for (const [chat] of sources) {
          await permit('media', chat);
        }
      };
      await allow();
      const stream = host.client.iterDownload(normalize(location), {
        size,
        dc: dcId,
        maxBytes: job.maxBytes,
        signal: job.abort.signal,
      });
      await writeFile(outputFile, checkedBytes(stream, size, allow), {
        mode: 0o600,
        flag: 'wx',
        signal: job.abort.signal,
      });
    },
  };
}

// Telegram usernames change owners. Bypass any entity cache and match the
// resolved peer, type and current username in the same server answer.
async function resolveChat(transport, value) {
  const username = value.chat.slice(1).toLowerCase();
  const { peer, users, chats } = await transport.invoke(
    new Api.contacts.ResolveUsername({ username })
  );
  const user = peer.className === 'PeerUser';
  requireMatch(user || peer.className === 'PeerChannel');
  const id = exact(user ? peer.userId : peer.channelId);
  const matches = (user ? users : chats).filter((e) => exact(e.id) === id);
  requireMatch(
    positive(id) && Number.isSafeInteger(Number(id)) && matches.length === 1
  );
  const [entity] = matches;
  requireMatch(
    entity.className === (user ? 'User' : 'Channel') &&
      entity.username?.toLowerCase() === username
  );
  return {
    ...value,
    chat: user ? id : `-100${id}`,
    chatName: value.chatName || entity.title || entity.username,
  };
}

async function checkTarget(host, { chat, folder }) {
  if (!chat.startsWith('@')) {
    const id = chat.startsWith('-100') ? chat.slice(4) : chat.replace(/^-/, '');
    requireMatch(positive(id) && Number.isSafeInteger(Number(id)));
  }
  requireMatch(
    isAbsolute(folder) && folder === folder.trim() && dirname(folder) !== folder
  );
  requireMatch(folder.length <= 1024 && !folder.includes('\0'));
  const root = await realpath(host.outputRoot);
  requireMatch(
    dirname(folder) === root && folder === join(root, basename(folder))
  );
}

export function metaExport(host) {
  const {
    client,
    userId,
    style = 'gramjs',
    home,
    storeDir,
    createHistoryExport,
    parseExport,
  } = host;
  requireMatch(positive(userId) && ['gramjs', 'teleproto'].includes(style));
  const transport = client[style];
  let starting = false;
  let job;
  async function permit(action, chat, folder) {
    requireMatch(
      (await host.authorize({ userId, client, action, chat, folder })) === true
    );
  }
  const env = {
    store: host.store,
    log: host.log,
    queue: host.queue,
    sleep: host.sleep,
    importer: () => ({ Api, helpers: { returnBigInt: BigInt } }),
    connection: {
      async withPeer(selected, chat, use) {
        requireMatch(selected === job.guard);
        await permit('history', chat);
        const peer = inputPeer(chat, await host.resolvePeer(chat));
        job.peers.set(peer, chat);
        return use(peer);
      },
    },
  };
  const actions = createHistoryExport(env, {
    userClient: () => job.guard,
    home,
    now: host.now,
    mediaDir: join(storeDir, 'media', 'telegram'),
    reveal: async (folder) => {
      requireMatch(folder === job.folder);
      const active = job;
      await permit('reveal', active.chat, folder);
      requireMatch(active === job && (await realpath(folder)) === folder);
      await host.reveal(folder);
    },
  });
  async function start(body) {
    if (starting) {
      return { ok: false, code: 'busy' };
    }
    starting = true;
    try {
      const before = await actions.exportStatus();
      if (['running', 'cancelling'].includes(before.job?.state)) {
        return { ok: false, code: 'busy' };
      }
      const parsed = parseExport(body);
      if (!parsed.ok) {
        return parsed;
      }
      const { sizeLimitMb, folder } = parsed.value;
      await checkTarget(host, parsed.value);
      await permit('start', parsed.value.chat, folder);
      const me = await transport.getMe();
      requireMatch(
        me?.className === 'User' && !me.bot && exact(me.id) === userId
      );
      let value = parsed.value;
      if (value.chat.startsWith('@')) {
        await permit('resolve', value.chat);
        value = await resolveChat(transport, value);
      }
      const { chat } = value;
      await permit('output', chat, folder);
      const path = await destination(folder, storeDir);
      requireMatch(path === folder);
      const next = {
        chat,
        folder: path,
        maxBytes: sizeLimitMb * 1048576,
        peers: new WeakMap(),
        pages: new Map(),
        abort: new globalThis.AbortController(),
      };
      next.guard = exportClient(host, transport, next, async (action, peer) => {
        next.abort.signal.throwIfAborted();
        await permit(action, peer);
        next.abort.signal.throwIfAborted();
      });
      const previous = job;
      job = next;
      let result;
      try {
        result = await actions.exportStart(value);
        return result;
      } finally {
        if (!result?.ok) {
          job = previous;
          await rmdir(path).catch(() => {});
        }
      }
    } finally {
      starting = false;
    }
  }
  const operations = {
    exportStart: start,
    exportDefaults: actions.exportDefaults,
    exportStatus: actions.exportStatus,
    async exportCancel() {
      const active = job;
      const answer = await actions.exportCancel();
      if (answer.job?.state === 'cancelling') {
        active.abort.abort();
      }
      return answer;
    },
    async exportReveal() {
      const { job: current } = await actions.exportStatus();
      if (current?.state !== 'done' || current.failed) {
        return { ok: false, code: 'no-export' };
      }
      return actions.exportReveal();
    },
  };
  return Object.fromEntries(
    Object.entries(operations).map(([name, run]) => [
      name,
      async (input) => {
        try {
          const current = job;
          await permit(name, current?.chat, current?.folder);
          requireMatch(current === job);
          return await run(input);
        } catch {
          return { ok: false, code: 'export-unverified' };
        }
      },
    ])
  );
}
