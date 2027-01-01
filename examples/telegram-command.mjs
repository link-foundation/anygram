// Application-owned entry point. The host supplies one authorized operation,
// a dedicated user profile and the exclusive lock for that account.
import { withTelegramAccount } from './telegram-session.mjs';
import { chatUsers, contacts } from './telegram-contacts.mjs';
import { greeting } from './telegram-greetings.mjs';
import { telegramExports } from './telegram-export.mjs';

export const commands = Object.freeze([
  'history-to-markdown',
  'chat-users',
  'add-chat-users-to-contacts',
  'message-members',
  'send-start',
  'send-greeting-sticker',
]);

async function history(ctx, host, input) {
  const { client, account, signal } = ctx;
  const job = telegramExports({
    client,
    account,
    store: host.privateDirectory,
    debug: host.debug,
    download: host.download,
  });
  const cancel = () => job.exportCancel();
  signal?.throwIfAborted();
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    job.exportStart({
      ...job.exportDefaults(true),
      ...input,
      formats: ['markdown', 'json', 'lino'],
    });
    return await job.exportWait();
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}

async function execute(ctx, host, command, input) {
  if (command === 'history-to-markdown') {
    return history(ctx, host, input);
  }
  if (command === 'chat-users') {
    return chatUsers(ctx, input.chat, input);
  }
  if (command === 'add-chat-users-to-contacts') {
    const result = await contacts(ctx, host, input);
    return typeof result === 'string'
      ? { status: result }
      : { status: 'preview', ...result };
  }
  if (input.operation !== command || input.account !== ctx.account) {
    throw new TypeError('Wrong greeting scope');
  }
  return greeting({ ...host, client: ctx.scoped, style: ctx.style }, input, {
    signal: ctx.signal,
    confirm: input.confirm,
    inspectOnly: input.inspectOnly,
  });
}

export async function runTelegramCommand(command, host) {
  if (!commands.includes(command) || host.command !== command) {
    throw new TypeError('Unknown Telegram command');
  }
  const { profile, store, allow } = host;
  const input = globalThis.structuredClone(host.input);
  const selected = { ...profile, store };
  const permit = async () => {
    selected.signal?.throwIfAborted();
    if (
      (await allow(
        command,
        selected.account,
        globalThis.structuredClone(input)
      )) !== true
    ) {
      throw new TypeError('Telegram command denied');
    }
    selected.signal?.throwIfAborted();
  };
  await permit();
  return withTelegramAccount(selected, async (ctx) => {
    await permit();
    return execute(ctx, host, command, input);
  });
}
