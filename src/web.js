import { parseUniqueJson } from './json.js';
import { dialogKind, identifier, positive } from './telegram-id.js';
import {
  validSchedule,
  webRead,
  verifiedResult,
  webProblem,
  matchesMessage,
  isDialog,
  isArchive,
  matchesQueue,
  matchesArchive,
  isPin,
  isReaction,
} from './web-request.js';
import { serverMessageId } from './portable.js';
import { digest } from './journal.js';
import { WorkerJournal } from './worker-journal.js';
import { UnsupportedError } from './errors.js';
import { input as readInput } from './input.js';
import { abortable } from './cancellation.js';

export { readWebEvidence } from './web-evidence.js';

function allowed(value, reason) {
  if (!value) {
    const error = new UnsupportedError(reason, 'web');
    throw Object.assign(error, { reason, alternatives: [] });
  }
}

function matches(url, client) {
  if (!globalThis.URL.canParse(url)) {
    return false;
  }
  const parsed = new globalThis.URL(url);
  return (
    parsed.origin === 'https://web.telegram.org' &&
    parsed.pathname === `/${client}/`
  );
}

function selector(client, message, channel) {
  allowed(
    positive(message) && serverMessageId(Number(message)),
    'invalid-message'
  );
  // Web K stores channel and supergroup IDs in a separate local range.
  // The wire request, intent fingerprint and server evidence stay unshifted.
  return client === 'a'
    ? `[data-testid="message"][data-message-id="${message}"]`
    : `.bubble[data-mid="${channel ? BigInt(message) + 4294967296n : message}"]`;
}

// The driver supplies authenticated facts. A DOM match alone has no authority.
async function inspect(config, ctx, request, signal) {
  validate(config, request);
  signal.throwIfAborted();
  const facts = await config.driver.inspect(ctx, signal, request);
  validate(config, request);
  allowed(
    matches(facts.url, config.client) && facts.build === config.build,
    'client-drift'
  );
  allowed(
    facts.account === config.account && facts.profile === config.profile,
    'wrong-session'
  );
  allowed(
    facts.peer === request.peer && facts.topic === request.topic,
    'wrong-target'
  );
  allowed(
    config.client !== 'k' || typeof facts.channel === 'boolean',
    'unknown-peer-kind'
  );
  allowed(
    facts.channel === undefined ||
      facts.channel === (dialogKind(request.peer) === 'channel'),
    'wrong-target'
  );
  // Scheduled messages have a separate per-peer ID space.
  allowed(
    request.operation === 'schedule'
      ? facts.scheduledMessage === request.message
      : facts.scheduledMessage === undefined,
    'wrong-view'
  );
  allowed(
    facts.tabs === 1 && facts.authorized === true && facts.online === true,
    'unavailable'
  );
  signal.throwIfAborted();
  return facts;
}

async function target(config, ctx, request, signal, found) {
  const facts = await inspect(config, ctx, request, signal);
  if (isDialog(request.operation)) {
    allowed(facts.exactDialogs === 1, 'ambiguous-dialog');
    return facts;
  }
  if (!found && ['send', 'search'].includes(request.operation)) {
    return facts;
  }
  const message = found ?? request.message;
  const query = selector(config.client, message, facts.channel);
  const count = await config.driver.count(ctx, query, signal);
  allowed(count === 1, 'ambiguous-message');
  // A virtualized lookup can outlive the session or the selected dialog.
  const current = await inspect(config, ctx, request, signal);
  allowed(
    selector(config.client, message, current.channel) === query,
    'wrong-target'
  );
  return current;
}

// Reconciliation remains possible if the right to post has since expired.
function authorizeChange(config, request, facts) {
  if (request.operation === 'draft') {
    allowed(
      facts.canDraft === true &&
        facts.plainComposer === true &&
        facts.draftText === '',
      'draft-unavailable'
    );
  }
  if (isArchive(request.operation)) {
    allowed(facts.canArchive === true, 'archive-denied');
  }
  if (isReaction(request.operation)) {
    allowed(
      facts.sendAs === request.account &&
        Array.isArray(facts.freeReactions) &&
        facts.freeReactions.includes(request.text),
      'reaction-unavailable'
    );
  }
  if (isPin(request.operation)) {
    allowed(facts.canPin === true, 'pin-denied');
    allowed(
      request.operation !== 'pin' || facts.silentPin === true,
      'silent-pin-unavailable'
    );
  }

  if (
    request.operation === 'edit'
      ? facts.editAuthor !== request.account ||
        facts.editableMessage !== request.message
      : ['send', 'reply'].includes(request.operation) &&
        (facts.sendAs !== request.account || facts.canSendFree !== true)
  ) {
    trace(config, 'text-denied');
    allowed(false, 'text-denied');
  }
}

function trace(config, stage) {
  try {
    config.trace?.(stage);
  } catch {
    // A diagnostic observer must never change a delivery decision.
  }
}

function validate(config, request) {
  const { binding } = config;
  allowed(
    binding.account === config.account &&
      binding.client === config.client &&
      binding.profile === config.profile &&
      binding.build === config.build,
    'route-mismatch'
  );
  allowed(
    config.enabled === true &&
      config.role === 'user' &&
      positive(config.account),
    'disabled'
  );
  allowed(
    config.profile && config.build && ['a', 'k'].includes(config.client),
    'unbound-profile'
  );
  const problem = webProblem(request);
  allowed(!problem, problem);
  if (
    !Array.isArray(config.operations) ||
    !config.operations.includes(request.operation)
  ) {
    trace(config, 'operation-denied');
    allowed(false, 'unsupported-operation');
  }
  allowed(
    request.account === config.account && request.client === config.client,
    'route-mismatch'
  );
}

function matchesContent(r, item) {
  if (r.operation === 'search') {
    return (
      item.text === r.text && item.exactMatches === 1 && item.complete === true
    );
  }
  return (
    webRead(r.operation) ||
    isPin(r.operation) ||
    (isReaction(r.operation)
      ? item.actor === r.account
      : item.sender === r.account && item.text === r.text)
  );
}

function sameTarget(r, item) {
  return (
    item.account === r.account &&
    item.peer === r.peer &&
    item.topic === r.topic &&
    matchesQueue(r, item)
  );
}

function serverItem(r, item) {
  return (
    item?.source === 'server' &&
    item.pending === false &&
    item.key === r.key &&
    sameTarget(r, item)
  );
}

function confirm(r, item) {
  if (!serverItem(r, item)) {
    return false;
  }
  if (r.operation === 'draft') {
    return (
      item.message === undefined &&
      item.emptyDraft !== true &&
      item.text === r.text &&
      validSchedule(item.draftDate)
    );
  }
  if (isDialog(r.operation)) {
    return matchesArchive(r, item);
  }
  if (!identifier(item.message) || !serverMessageId(Number(item.message))) {
    return false;
  }
  if (r.operation === 'reply' && item.replyPeer !== r.peer) {
    return false;
  }
  return (
    (r.operation === 'search' || matchesMessage(r, item)) &&
    matchesContent(r, item)
  );
}

async function needsSubmission(request, read) {
  if (request.operation === 'draft') {
    const before = await read();
    allowed(
      serverItem(request, before) &&
        before.message === undefined &&
        before.emptyDraft === true &&
        before.text === undefined &&
        before.draftDate === undefined,
      'draft-not-empty'
    );
    return true;
  }
  const operation = {
    archive: 'unarchive',
    unarchive: 'archive',
    pin: 'unpin',
    unpin: 'pin',
    reaction: 'unreact',
    unreact: 'reaction',
  }[request.operation];
  if (!operation) {
    return true;
  }
  const before = await read();
  const needed = confirm({ ...request, operation }, before);
  if (isArchive(request.operation)) {
    allowed(needed || confirm(request, before), 'archive-state-unavailable');
    return needed;
  }
  const pin = isPin(request.operation);
  allowed(
    (pin || before?.availableFree === true) &&
      (needed || confirm(request, before)),
    pin ? 'pin-state-unavailable' : 'reaction-unavailable'
  );
  return needed;
}

async function readReceipt(config, ctx, request, item, signal) {
  if (request.operation === 'dialogs') {
    return {
      state: 'verified',
      key: request.key,
      peer: item.peer,
      archived: item.archived,
    };
  }
  const message = item.message;
  if (request.operation === 'search') {
    await target(config, ctx, request, signal, message);
  }
  return {
    key: request.key,
    state: 'verified',
    message,
    ...(request.operation === 'schedule' && {
      scheduledAt: item.scheduledAt,
    }),
    ...(request.operation === 'thread' && { topic: request.topic }),
  };
}

function matchesView(request, item, current) {
  if (request.operation === 'draft') {
    return current.plainComposer === true && current.draftText === request.text;
  }
  return (
    request.operation !== 'dialogs' || current.dialogArchived === item.archived
  );
}

function writeTarget(request, item) {
  if (request.operation === 'draft') {
    return { peer: request.peer, draftDate: item.draftDate };
  }
  return isArchive(request.operation)
    ? { peer: item.peer, archived: item.archived }
    : { message: item.message };
}

async function run(config, ctx, request, store, signal) {
  validate(config, request);
  const key = digest(JSON.stringify(['web', request.account, request.key]));
  const fingerprint = digest(
    JSON.stringify([
      request.client,
      request.operation,
      request.peer,
      request.topic,
      request.message,
      request.text,
    ])
  );
  const change = (fn) =>
    store.transaction(key, (state) => {
      allowed(
        (state.fingerprint === undefined && state.result === undefined) ||
          state.fingerprint === fingerprint,
        'intent-conflict'
      );
      return fn(state);
    });
  const initial = await target(config, ctx, request, signal);
  const write = !webRead(request.operation);
  const method =
    {
      draft: 'saveDraft',
      archive: 'editPeerFolders',
      unarchive: 'editPeerFolders',
      edit: 'editMessageText',
      pin: 'pinChatMessage',
      unpin: 'unpinChatMessage',
      reaction: 'setMessageReaction',
      unreact: 'setMessageReaction',
    }[request.operation] ?? 'sendMessage';
  const params = { chat_id: request.peer, message_thread_id: request.topic };
  const unknown = { state: 'uncertain', key: request.key };
  const read = () =>
    config.pacing.run(
      {
        draft: 'getPeerDialogs',
        dialogs: 'getPeerDialogs',
        schedule: 'getScheduledMessages',
        thread: 'getReplies',
        search: 'searchMessages',
        archive: 'getPeerDialogs',
        unarchive: 'getPeerDialogs',
      }[request.operation] ?? 'getMessages',
      params,
      { signal },
      async () => {
        if (!write) {
          await change((state) => {
            state.fingerprint = fingerprint;
          });
        }
        await target(config, ctx, request, signal);
        return config.driver.verify(ctx, request, signal);
      }
    );
  const submit = async () => {
    authorizeChange(
      config,
      request,
      await target(config, ctx, request, signal)
    );
    const first = await change((state) => {
      if (state.fingerprint) {
        return false;
      }
      state.fingerprint = fingerprint;
      return true;
    });
    if (first) {
      authorizeChange(
        config,
        request,
        await target(config, ctx, request, signal)
      );
      trace(config, 'intent-saved');
      validate(config, request);
      signal.throwIfAborted();
      await config.driver.submit(ctx, request, signal);
    }
  };
  // Keep the key bound to the same target even for a read. Only writes
  // have a durable receipt, including when opening an older journal.
  const receipt = (result) => {
    const value = verifiedResult(request, result);
    if (!value) {
      trace(config, 'invalid-receipt');
      return unknown;
    }
    return value;
  };
  const saved = await change((state) => (write ? state.result : undefined));
  if (saved !== undefined) {
    await target(config, ctx, request, signal);
    return receipt(saved);
  }
  try {
    if (write && !(await change((state) => state.fingerprint))) {
      authorizeChange(config, request, initial);
      if (await needsSubmission(request, read)) {
        await config.pacing.run(method, params, { signal }, submit);
      } else {
        await change((state) => {
          state.fingerprint = fingerprint;
        });
      }
    }
    signal.throwIfAborted();
    const item = await read();
    signal.throwIfAborted();
    const current = await target(config, ctx, request, signal);
    if (!confirm(request, item) || !matchesView(request, item, current)) {
      trace(config, 'evidence-mismatch');
      return unknown;
    }
    if (!write) {
      return await readReceipt(config, ctx, request, item, signal);
    }
    const result = await change((state) => {
      if (state.result === undefined) {
        state.result = {
          state: 'verified',
          key: request.key,
          ...writeTarget(request, item),
          ...(isReaction(request.operation) && {
            reaction: item.reaction,
            chosen: item.chosen,
          }),
          ...(isPin(request.operation) && { pinned: item.pinned }),
          ...(request.operation === 'reply' && { replyTo: request.message }),
        };
      }
      return state.result;
    });
    return receipt(result);
  } catch (error) {
    if (await change((state) => state.fingerprint)) {
      return unknown;
    }
    throw error;
  }
}

/** Register before navigation. The host owns and closes the isolated profile. */
export function mountTelegramWeb(options, ready) {
  const { account, client, profile, build } = options;
  // Keep policy revocation live while pinning the authorized route.
  const config = Object.create(options, {
    binding: { value: { account, client, profile, build } },
  });
  const { commander, store = new WorkerJournal() } = config;
  const lifetime = new globalThis.AbortController();
  let running;
  const stop = () => lifetime.abort();
  const unregister = commander.pageTrigger({
    name: `anygram-web-${client}`,
    condition: ({ url }) => matches(url, client),
    action: async (ctx) => {
      const action = new globalThis.AbortController();
      const signal = globalThis.AbortSignal.any([
        ctx.abortSignal,
        lifetime.signal,
        action.signal,
      ]);
      if (signal.aborted) {
        return;
      }
      const invoke = async (input, cancel) => {
        allowed(!running, 'busy');
        const scope = cancel
          ? globalThis.AbortSignal.any([signal, cancel])
          : signal;
        const {
          key,
          account,
          client,
          peer,
          topic,
          operation,
          message,
          text,
          write,
        } = input;
        const request = Object.freeze({
          key,
          account,
          client,
          peer,
          topic,
          operation,
          message,
          text,
          write,
        });
        running = run(config, ctx, request, store, scope);
        try {
          return await running;
        } finally {
          running = undefined;
        }
      };
      try {
        await abortable(Promise.resolve(ready(invoke, signal)), signal);
      } catch {
        if (!signal.aborted) {
          throw new Error('Web action failed');
        }
      } finally {
        action.abort();
        await running?.catch(() => {});
      }
    },
  });
  // Loss of a renderer, tab or browser may not emit a navigation event.
  const { page } = config;
  const browser = page?.context?.().browser();
  browser?.on('disconnected', stop);
  page?.on('crash', stop);
  page?.on('close', stop);
  if (page?.isClosed() || browser?.isConnected() === false) {
    stop();
  }
  return async () => {
    stop();
    browser?.off('disconnected', stop);
    page?.off('crash', stop);
    page?.off('close', stop);
    unregister();
    await running?.catch(() => {});
  };
}

// One request and one response per dedicated helper process, no sockets.
export async function serveWeb(
  invoke,
  signal,
  input = process.stdin,
  output = process.stdout
) {
  const body = await readInput(input, 65536, signal, allowed);
  signal.throwIfAborted();
  const envelope = parseUniqueJson(body);
  allowed(envelope.version === 1, 'bridge-version');
  const problem = webProblem(envelope.request);
  allowed(!problem, problem);
  const result = await invoke(envelope.request, signal);
  output.write(`${JSON.stringify({ version: 1, result })}\n`);
}
