import { botSdkNames } from '../factory.js';
import { checkedBotMethods } from '../bot-checked.js';
import { listen, outputRows } from './stream.js';
import { userAction } from './user-peer.js';
import { botReceipt } from './receipt.js';
import {
  updateFilter,
  webhookInfo,
  webhookTarget,
  webhookChange,
} from './webhook.js';
import { webOperations, isArchive, isPin, isReaction } from '../web-request.js';
import { download } from './download.js';
import { runHelper, webRequest } from './web.js';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { lstat } from 'node:fs/promises';
import { encodeRecord } from '../records.js';
import { createClient, InputFile, snapshotJournal } from '../index.js';
import { checkIdentity, pendingSession } from './identity.js';
import { input } from '../input.js';
import { readTextFile } from '../storage.js';
import { CliSessionStore, sessionCommand, withLogin } from './session.js';
import {
  argumentsOf,
  commands,
  profileTree,
  requireOption,
} from './options.js';

async function readProfile(home, o, signal) {
  const file = join(home, `${o.account}.lino`);
  const directory = await lstat(home);
  requireOption(directory.isDirectory());
  if (process.platform !== 'win32') {
    requireOption(
      !(directory.mode & 0o077) && directory.uid === process.getuid()
    );
  }
  const profile = profileTree(
    await readTextFile(file, { signal, maxBytes: 4096, privateFile: true })
  );
  requireOption(
    profile.account === o.account && ['bot', 'user'].includes(profile.role)
  );
  requireOption(o.role === 'both' || profile.role === o.role);
  return profile;
}

function applyProfile(o, profile, emit) {
  o.role = profile.role;
  o.identity = profile.identity;
  if (o.stream) {
    requireOption(
      (profile.backend === 'native' || botSdkNames.includes(profile.backend)) &&
        (o.dryRun || typeof emit === 'function')
    );
    requireOption(o.batches === undefined || o.identity);
    o.emit = emit;
  }
  if (!o.explicitFormat) {
    o.format = profile.format ?? 'lino';
  }
}

function act(client, o, signal) {
  const options = { signal, limit: o.limit };
  const sending =
    o.role === 'user' ? { signal, randomId: o.randomId } : { signal };
  const bot = (method, params) => client.callBotApi(method, params, { signal });
  const actions = {
    lookup: () =>
      o.role === 'bot'
        ? checkedBotMethods(bot).getChat({ chat_id: o.chat })
        : client.getEntity(o.chat, { signal }),
    dialogs: () =>
      o.stream
        ? outputRows(
            client.iterDialogs({ ...options, pageSize: 16, maxPages: 100 }),
            o,
            signal
          )
        : client.getDialogs(options),
    send: () => client.sendMessage(o.chat, o.text, sending),
    reply: () =>
      client.sendMessage(o.chat, o.text, {
        ...sending,
        ...(o.role === 'bot'
          ? { reply_parameters: { message_id: o.message } }
          : { replyTo: o.replyTo }),
      }),
    edit: () =>
      client.editMessage(o.chat, { id: o.message, text: o.text, signal }),
    delete: () =>
      o.role === 'bot'
        ? bot('deleteMessage', { chat_id: o.chat, message_id: o.message })
        : client.deleteMessages(o.chat, [o.message], { signal }),
    upload: () =>
      client.sendFile(o.chat, { file: new InputFile(o.file), ...sending }),
    download: () => download(client, o, signal),
    listen: () => listen(client, o, signal),
    'webhook info': async () => webhookInfo(await bot('getWebhookInfo', {})),
    'webhook set': () =>
      webhookChange(bot('setWebhook', { ...o.target, ...o.filter })),
    'webhook delete': () => webhookChange(bot('deleteWebhook', {})),
    limits: () => client.pacing.health(),
    journal: () => client.recovery.health(),
    recover: () =>
      client.recovery
        .reconcile({ signal })
        .then(() => client.recovery.health()),
  };
  return actions[o.command]();
}

async function localCommand(o, signal) {
  if (o.role === 'any') {
    return describe(o);
  }
  if (o.dryRun) {
    return { command: o.command, dryRun: true };
  }
  return await snapshotJournal(o.directory, {
    output: o.output,
    checksum: o.checksum,
    signal,
  });
}

export async function runCommand(
  args,
  {
    env = process.env,
    stdin = process.stdin,
    signal = new globalThis.AbortController().signal,
    emit,
    create = createClient,
    helper = runHelper,
  } = {}
) {
  const o = argumentsOf(args);
  signal.throwIfAborted();
  if (['offline', 'any'].includes(o.role)) {
    return { format: o.format, value: await localCommand(o, signal) };
  }
  const home = env.ANYGRAM_HOME ?? join(homedir(), '.anygram', 'profiles');
  const profile = await readProfile(home, o, signal);
  applyProfile(o, profile, emit);
  const web = checkRoute(profile, o);
  const key = `ANYGRAM_${o.account.toUpperCase().replaceAll('-', '_')}_`;
  o.filter = updateFilter(o);
  if (o.command === 'webhook set') {
    o.target = webhookTarget(o, env, key);
  }
  if (o.dryRun) {
    return {
      format: o.format,
      value: {
        account: o.account,
        role: o.role,
        command: o.command,
        backend: profile.backend,
        dryRun: true,
      },
    };
  }
  if (o.stdin) {
    o.text = await input(stdin, 16384, signal);
  }
  if (web) {
    return {
      format: o.format,
      value: await helper(
        env[`${key}WEB_HELPER`],
        webRequest(profile, o),
        signal
      ),
    };
  }
  const sessionStore = new CliSessionStore(join(home, `${o.account}.session`));
  const value = await execute({
    o,
    env,
    stdin,
    signal,
    sessionStore,
    create,
    key,
  });
  return o.stream ? { streamed: true } : { format: o.format, value };
}

async function execute({ o, env, stdin, signal, sessionStore, create, key }) {
  const token = env[`${key}TOKEN`];
  if (o.command === 'auth status') {
    return {
      role: o.role,
      configured:
        o.role === 'bot' ? !!token : !!(await sessionStore.load({ signal })),
    };
  }
  if (['auth import', 'auth export', 'auth logout'].includes(o.command)) {
    return sessionCommand(o, sessionStore, stdin, signal);
  }
  const backend = o.backend ?? 'native';
  const base = {
    backend,
    durability: {
      directory: join(sessionStore.path, '..', 'journal'),
      account: `${o.role}/${o.account}`,
      backend,
    },
  };
  const local = ['limits', 'journal'].includes(o.command);
  if (o.role === 'bot') {
    requireOption(token);
    const client = await create({
      ...base,
      token,
      ...(botSdkNames.includes(backend)
        ? { native: false, libraries: [backend] }
        : {}),
    });
    if (o.command === 'whoami') {
      return checkIdentity(client, o, signal);
    }
    if (o.identity && !local) {
      await checkIdentity(client, o, signal);
    }
    return botReceipt(o, await act(client, o, signal));
  }
  const apiId = Number(env[`${key}API_ID`]);
  const apiHash = env[`${key}API_HASH`];
  requireOption(Number.isSafeInteger(apiId) && apiId > 0 && apiHash);
  const session = await sessionStore.load({ signal });
  const connect = async (start) => {
    requireOption(start || session);
    const pending = pendingSession(sessionStore, session);
    const client = await create({
      ...base,
      apiId,
      apiHash,
      sessionStore: pending,
      session,
    });
    if (local) {
      return act(client, o, signal);
    }
    return client.withConnection(
      async (scoped) => {
        const me = await checkIdentity(scoped, o, signal);
        await pending.accept();
        signal.throwIfAborted();
        if (o.command === 'whoami' || start) {
          return me;
        }
        return o.command === 'download' || commands[o.command].includes('chat')
          ? userAction(scoped, o, me, signal, act)
          : act(scoped, o, signal);
      },
      { signal, start }
    );
  };
  return o.command === 'auth login'
    ? withLogin(stdin, signal, connect)
    : connect();
}

export function render({ format, value }) {
  return encodeRecord(value, format);
}

const webOnly = (name) =>
  name === 'search' ||
  name === 'draft' ||
  name === 'schedule' ||
  name === 'thread' ||
  name === 'inspect' ||
  isArchive(name) ||
  isPin(name) ||
  isReaction(name);

function checkRoute(profile, o) {
  requireOption((o.backend ?? 'native') === profile.backend);
  if (profile.backend === 'native' || botSdkNames.includes(profile.backend)) {
    requireOption(
      o.topic === undefined && o.key === undefined && !webOnly(o.command)
    );
    return false;
  }
  webRequest(profile, o);
  return true;
}
function describe(o) {
  const backend = o.backend ?? 'native';
  if (o.command === 'doctor') {
    return { node: process.version, backend };
  }
  if (o.command === 'help') {
    return {
      version: 1,
      commands,
      options: {
        'webhook set': [
          '--url or account WEBHOOK_URL',
          'account WEBHOOK_SECRET',
          '--allowed-updates',
        ],
        listen: [
          '--once [--stream] or --stream --batches 1..100 --write --confirm with identity',
          '--allowed-updates with --write',
        ],
        dialogs: ['native --stream', 'web --chat --key'],
        history: ['--stream'],
        download: ['bot --file', 'user --chat --message'],
      },
    };
  }
  const sdk = botSdkNames.includes(backend);
  const web = !sdk && backend !== 'native';
  return {
    version: 1,
    backend,
    commands: Object.fromEntries(
      Object.entries(commands)
        .filter(([name, [role]]) => {
          if (web) {
            return webOperations.includes(name);
          }
          return !webOnly(name) && (!sdk || ['bot', 'both'].includes(role));
        })
        .map(([name, spec]) =>
          web && name === 'dialogs'
            ? [name, ['user', 'chat', 'key']]
            : sdk
              ? [name, ['bot', ...spec.slice(1)]]
              : [name, spec]
        )
    ),
  };
}
