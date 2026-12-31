// One connected user per instance. The host retains the session and decides
// whether to reveal a completed folder on the machine running the export.
import { mkdir, realpath, writeFile, link, rm } from 'node:fs/promises';
import { dirname, isAbsolute, basename, join, relative, sep } from 'node:path';
import { samePeerId } from '../src/account-message-id.js';
import { identifier, positive } from '../src/telegram-id.js';
import { parseTelegramLink } from '../src/chat-links.js';
import { archive, renderArchive } from './telegram-archive.mjs';

function check(ok) {
  if (!ok) {
    throw new TypeError('Invalid Telegram export');
  }
}

function target(chat) {
  check(typeof chat === 'string');
  if (identifier(chat)) {
    return chat;
  }
  check(/^(@\w+|(?:https:\/\/)?t\.me\/(?:\w+|c\/\d+)(?:\/\d+)?)$/.test(chat));
  const link = parseTelegramLink(chat);
  if (link.type === 'privateMessage') {
    return target(`-100${link.channelId}`);
  }
  check(link.type === 'public');
  return `@${link.username}`;
}

function date(input) {
  if (input === undefined) {
    return;
  }
  check(typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input));
  check(new Date(input).toISOString().slice(0, 10) === input);
  return input;
}

function exportDefaults(cli = false) {
  return {
    scope: cli ? 'active' : 'all',
    gapHours: 4,
    maxLines: 1500,
    formats: [cli ? 'markdown' : 'html'],
    limit: 10000,
    media: 'none',
    sizeLimitMb: 8,
  };
}

function options(request) {
  const defaults = exportDefaults();
  const keys = new Set([
    ...Object.keys(defaults),
    'folder',
    'from',
    'to',
    'chat',
  ]);
  check(Object.keys(request).every((key) => keys.has(key)));
  const value = { ...defaults, ...request };
  const { folder, formats, gapHours, scope, maxLines, sizeLimitMb, limit } =
    value;
  check(isAbsolute(folder) && ['active', 'all'].includes(scope));
  check(Number.isFinite(gapHours) && gapHours >= 0.01 && gapHours <= 168);
  for (const [n, min, max] of [
    [maxLines, 32, 1500],
    [sizeLimitMb, 1, 4000],
    [limit, 1, 10000],
  ]) {
    check(Number.isInteger(n) && n >= min && n <= max);
  }
  check(['none', 'all'].includes(value.media));
  check(
    Array.isArray(formats) &&
      formats.length &&
      formats.every((f) => ['markdown', 'html', 'json', 'lino'].includes(f))
  );
  const from = date(value.from);
  const to = date(value.to);
  check(!from || !to || from <= to);
  return { ...value, formats: [...new Set(formats)], peer: target(value.chat) };
}

export async function destination(folder, store) {
  const parent = await realpath(dirname(folder));
  const path = join(parent, basename(folder));
  const diff = relative(await realpath(store), path);
  check(diff === '..' || diff.startsWith(`..${sep}`) || isAbsolute(diff));
  await mkdir(path, { mode: 0o700 });
  return path;
}

function* segments(rows, maxLines) {
  let part = 1;
  let lines = [];
  let records = [];
  // Reserve four physical lines for headings, links and whitespace.
  const capacity = maxLines - 4;
  for (const row of rows) {
    const text = [
      `${row.timestamp} #${row.id}`,
      ...row.text.split(/\r\n?|\n/).map((s) => `    ${s}`),
    ];
    let originalPart;
    for (let i = 0; i < text.length; ) {
      if (lines.length === capacity) {
        yield { part, lines, records, more: true };
        part++;
        lines = [];
        records = [];
      }
      records.push(
        originalPart ? { id: row.id, originalPart, continuation: true } : row
      );
      originalPart ??= part;
      const available = capacity - lines.length;
      lines.push(...text.slice(i, i + available));
      i += available;
    }
  }
  yield { part, lines, records, more: false };
}

async function writeParts(data, maxLines, save) {
  for (const { part, lines, records, more } of segments(data.rows, maxLines)) {
    const name = `history-${part}`;
    const links = [`[JSON](${name}.json)`];
    if (part > 1) {
      links.push(`[Previous](history-${part - 1}.md)`);
    }
    if (more) {
      links.push(`[Next](history-${part + 1}.md)`);
    }
    const json = records.map((row) => JSON.stringify(row)).join(',\n');
    await save(`${name}.json`, `[\n${json}\n]`);
    await save(
      `${name}.md`,
      [`# History ${part}`, links.join(' '), '', ...lines].join('\n')
    );
  }
}

async function writeReport(data, request, save) {
  for (const format of request.formats) {
    if (format === 'markdown') {
      await writeParts(data, request.maxLines, save);
    } else {
      await save(
        `result.${format}`,
        renderArchive(data, format, request.limit)[0] ?? ''
      );
    }
  }
}

async function* bounded(source, maxBytes, signal) {
  let size = 0;
  check(source instanceof Uint8Array || source?.[Symbol.asyncIterator]);
  for await (const bytes of source instanceof Uint8Array ? [source] : source) {
    signal.throwIfAborted();
    check(bytes instanceof Uint8Array);
    size += bytes.length;
    check(size <= maxBytes);
    yield bytes;
  }
  check(size > 0);
}

async function savePrivate(folder, name, body, signal) {
  const temp = join(folder, `.${name}.partial`);
  try {
    await writeFile(temp, body, { mode: 0o600, flag: 'wx', signal });
    signal.throwIfAborted();
    await link(temp, join(folder, name));
  } finally {
    await rm(temp, { force: true });
  }
}

export function telegramExports({
  client,
  account,
  store,
  reveal,
  download,
  debug,
}) {
  let job;
  let done;
  let controller;
  let folder;
  const exportStatus = () => ({ ...job });
  async function execute(request, signal) {
    signal.throwIfAborted();
    folder = await destination(request.folder, store);
    signal.throwIfAborted();
    const me = await client.getMe({ signal });
    check(positive(account) && !me?.bot && samePeerId(me?.id, account));
    const save = (name, body) => savePrivate(folder, name, body, signal);
    job.phase = 'reading';
    const data = await archive(client, request.peer, {
      full: request.scope === 'all',
      limit: request.limit,
      signal,
      gapHours: request.gapHours,
      from: request.from,
      to: request.to,
      progress: (count) => {
        job.count = count;
      },
      media:
        request.media === 'all'
          ? async (message, id) => {
              const maxBytes = request.sizeLimitMb * 1024 * 1024;
              const name = `media-${id}.bin`;
              try {
                const bytes = await download(message, { maxBytes, signal });
                await save(name, bounded(bytes, maxBytes, signal));
                return name;
              } catch {
                signal.throwIfAborted();
                job.mediaFailures++;
                return 'failed';
              }
            }
          : undefined,
    });
    job.phase = 'writing';
    job.boundary = data.boundary;
    await writeReport(data, request, save);
    signal.throwIfAborted();
    job.phase = data.boundary === 'limit' ? 'limited' : 'complete';
  }
  function exportStart(input) {
    check(!controller);
    const request = options(input);
    check(request.media === 'none' || typeof download === 'function');
    const { scope, gapHours, maxLines } = request;
    job = {
      scope,
      gapHours,
      maxLines,
      phase: 'starting',
      count: 0,
      mediaFailures: 0,
    };
    controller = new globalThis.AbortController();
    const { signal } = controller;
    done = execute(request, signal)
      .catch(() => {
        const stage = job.phase;
        job.phase = signal.aborted ? 'cancelled' : 'failed';
        try {
          debug?.({ event: 'export.stopped', stage, phase: job.phase });
        } catch {
          // Diagnostics cannot affect the terminal state.
        }
      })
      .finally(() => {
        controller = undefined;
      });
    return exportStatus();
  }
  return {
    exportDefaults,
    exportStart,
    exportStatus,
    async exportWait() {
      await done;
      return exportStatus();
    },
    async exportCancel() {
      controller?.abort();
      await done;
      return exportStatus();
    },
    exportReveal() {
      check(!controller && ['complete', 'limited'].includes(job?.phase));
      return reveal(folder);
    },
  };
}
