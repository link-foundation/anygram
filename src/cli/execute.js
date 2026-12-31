import {
  updateFilter,
  webhookInfo,
  webhookTarget,
  webhookChange,
} from './webhook.js';
import { webOperations, isPin } from '../web-request.js';
import { download } from './download.js';
import { runHelper, webRequest } from './web.js';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { lstat, writeFile, rm } from 'node:fs/promises';
import { encodeRecord } from '../records.js';
import { createClient, InputFile, Session } from '../index.js';
import { FileSessionStore, readTextFile } from '../storage.js';
import { abortable } from '../cancellation.js';
import {
  argumentsOf,
  commands,
  profileTree,
  requireOption,
} from './options.js';

const access = async (path, directory) => {
  const meta = await lstat(path);
  requireOption(directory ? meta.isDirectory() : meta.isFile());
  if (process.platform !== 'win32') {
    requireOption(!(meta.mode & 0o077) && meta.uid === process.getuid());
  }
};
async function readProfile(home, o, signal) {
  const file = join(home, `${o.account}.lino`);
  await access(home, true);
  await access(file, false);
  const profile = profileTree(
    await readTextFile(file, { signal, maxBytes: 4096 })
  );
  requireOption(
    profile.account === o.account && ['bot', 'user'].includes(profile.role)
  );
  requireOption(o.role === 'both' || profile.role === o.role);
  return profile;
}

async function input(stream, max, signal) {
  requireOption(!stream.isTTY);
  const parts = [];
  let size = 0;
  const reader = stream[Symbol.asyncIterator]();
  for (;;) {
    const { done, value: chunk } = await abortable(reader.next(), signal);
    if (done) {
      break;
    }
    signal?.throwIfAborted();
    size += Buffer.byteLength(chunk);
    requireOption(size <= max);
    parts.push(Buffer.from(chunk));
  }
  return Buffer.concat(parts).toString('utf8');
}

async function sessionCommand(o, store, stdin, signal) {
  if (o.command === 'auth logout') {
    await rm(store.path);
    return { localSession: false };
  }
  const importing = o.command === 'auth import';
  const value = importing
    ? (await input(stdin, 8192, signal)).trim()
    : await store.load({ signal });
  const session = new Session(value);
  requireOption(session.options().authKey);
  if (importing) {
    await writeFile(store.path, session.save(), {
      mode: 0o600,
      flag: 'wx',
      signal,
    });
  } else {
    requireOption(o.output);
    await writeFile(o.output, session.save(), {
      mode: 0o600,
      flag: 'wx',
      signal,
    });
  }
  return { saved: true };
}

function login(stdin, signal) {
  requireOption(!stdin.isTTY);
  const reader = stdin[Symbol.asyncIterator]();
  let buffered = Buffer.alloc(0);
  let size = 0;
  const field = async (key) => {
    signal.throwIfAborted();
    while (!buffered.includes('\n')) {
      const { done, value } = await abortable(reader.next(), signal);
      requireOption(!done);
      size += Buffer.byteLength(value);
      requireOption(size <= 4096);
      buffered = Buffer.concat([buffered, Buffer.from(value)]);
    }
    const end = buffered.indexOf('\n');
    const entry = JSON.parse(
      new globalThis.TextDecoder('utf-8', { fatal: true }).decode(
        buffered.subarray(0, end)
      )
    );
    buffered = buffered.subarray(end + 1);
    requireOption(typeof entry?.[key] === 'string');
    return entry[key];
  };
  return {
    phoneNumber: () => field('phoneNumber'),
    phoneCode: () => field('phoneCode'),
    password: () => field('password'),
  };
}

function act(client, o, signal) {
  const options = { signal, limit: o.limit };
  const bot = (method, params) => client.callBotApi(method, params, { signal });
  const actions = {
    whoami: () => client.getMe({ signal }),
    'auth login': () => client.getMe({ signal }),
    lookup: () =>
      o.role === 'bot'
        ? bot('getChat', { chat_id: o.chat })
        : client.getEntity(o.chat, { signal }),
    dialogs: () => client.getDialogs(options),
    history: () => client.getMessages(o.chat, options),
    send: () => client.sendMessage(o.chat, o.text, { signal }),
    reply: () =>
      client.sendMessage(o.chat, o.text, {
        signal,
        ...(o.role === 'bot'
          ? { reply_parameters: { message_id: o.message } }
          : { replyTo: o.message }),
      }),
    edit: () =>
      client.editMessage(o.chat, { id: o.message, text: o.text, signal }),
    delete: () => client.deleteMessages(o.chat, [o.message], { signal }),
    upload: () =>
      client.sendFile(o.chat, { file: new InputFile(o.file), signal }),
    download: () => download(client, o, signal),
    listen: () =>
      bot('getUpdates', { limit: o.limit, timeout: 20, ...o.filter }),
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

export async function runCommand(
  args,
  {
    env = process.env,
    stdin = process.stdin,
    signal = new globalThis.AbortController().signal,
    create = createClient,
    helper = runHelper,
  } = {}
) {
  const o = argumentsOf(args);
  signal.throwIfAborted();
  if (o.role === 'any') {
    return { format: o.format, value: describe(o) };
  }
  const home = env.ANYGRAM_HOME ?? join(homedir(), '.anygram', 'profiles');
  const profile = await readProfile(home, o, signal);
  o.role = profile.role;
  if (!o.explicitFormat) {
    o.format = profile.format ?? 'lino';
  }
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
  const sessionStore = new FileSessionStore(
    join(home, `${o.account}.session`),
    { maxBytes: 8192 }
  );
  const value = await execute({
    o,
    env,
    stdin,
    signal,
    sessionStore,
    create,
    key,
  });
  return { format: o.format, value };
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
  const base = {
    backend: 'native',
    durability: {
      directory: join(sessionStore.path, '..', 'journal'),
      account: `${o.role}/${o.account}`,
      backend: 'native',
    },
  };
  if (o.role === 'bot') {
    requireOption(token);
    return act(await create({ ...base, token }), o, signal);
  }
  const apiId = Number(env[`${key}API_ID`]);
  const apiHash = env[`${key}API_HASH`];
  requireOption(Number.isSafeInteger(apiId) && apiId > 0 && apiHash);
  const start = o.command === 'auth login' ? login(stdin, signal) : undefined;
  requireOption(start || (await sessionStore.load({ signal })));
  const client = await create({ ...base, apiId, apiHash, sessionStore });
  return client.withConnection((scoped) => act(scoped, o, signal), {
    signal,
    start,
  });
}

export function render({ format, value }) {
  return encodeRecord(value, format);
}

const webOnly = (name) => name === 'inspect' || isPin(name);

function checkRoute(profile, o) {
  requireOption((o.backend ?? 'native') === profile.backend);
  if (profile.backend === 'native') {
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
        listen: ['--allowed-updates with --write'],
      },
    };
  }
  const web = backend !== 'native';
  return {
    version: 1,
    backend,
    commands: Object.fromEntries(
      Object.entries(commands).filter(([name]) =>
        web ? webOperations.includes(name) : !webOnly(name)
      )
    ),
  };
}
