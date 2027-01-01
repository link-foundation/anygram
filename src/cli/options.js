import { botSdkNames } from '../factory.js';
import { identifier, positive } from '../telegram-id.js';
import { serverMessageId, validBotId } from '../portable.js';
import { makeConfig } from 'lino-arguments';
import { checkDocument, Parser } from 'links-notation';

const backends = ['native', 'web-a', 'web-k', ...botSdkNames];
const strings = [
  'allowed-updates',
  'batches',
  'account',
  'backend',
  'format',
  'chat',
  'text',
  'message',
  'file',
  'directory',
  'checksum',
  'output',
  'url',
  'limit',
  'key',
  'topic',
];
const flags = [
  'stream',
  'once',
  'dry-run',
  'write',
  'confirm',
  'help',
  'stdin',
];
const options = new Set([...strings, ...flags]);
export const commands = {
  help: ['any'],
  doctor: ['any'],
  capabilities: ['any'],
  'auth status': ['both'],
  'auth login': ['user', 'write'],
  'auth logout': ['user', 'confirm'],
  'auth import': ['user', 'confirm'],
  'auth export': ['user', 'confirm', 'output'],
  whoami: ['both'],
  search: ['user', 'chat', 'text'],
  schedule: ['user', 'chat', 'message'],
  thread: ['user', 'chat', 'topic', 'message'],
  inspect: ['user', 'chat', 'message'],
  draft: ['user', 'write', 'chat', 'text'],
  archive: ['user', 'confirm', 'chat'],
  unarchive: ['user', 'confirm', 'chat'],
  pin: ['user', 'confirm', 'chat', 'message'],
  unpin: ['user', 'confirm', 'chat', 'message'],
  reaction: ['user', 'write', 'chat', 'message', 'text'],
  unreact: ['user', 'write', 'chat', 'message', 'text'],
  lookup: ['both', 'chat'],
  dialogs: ['user'],
  history: ['user', 'chat'],
  send: ['both', 'write', 'chat', 'text'],
  reply: ['both', 'write', 'chat', 'text', 'message'],
  edit: ['both', 'write', 'chat', 'message', 'text'],
  delete: ['both', 'confirm', 'chat', 'message'],
  upload: ['both', 'write', 'chat', 'file'],
  download: ['both', 'write', 'output'],
  listen: ['bot', 'once'],
  'webhook info': ['bot'],
  'webhook set': ['bot', 'confirm'],
  'webhook delete': ['bot', 'confirm'],
  limits: ['both'],
  journal: ['both'],
  'journal backup': ['offline', 'confirm', 'directory', 'output'],
  'journal restore': ['offline', 'confirm', 'directory', 'checksum', 'output'],
  'journal verify': ['offline', 'directory', 'checksum'],
  recover: ['both', 'confirm'],
};
export function requireOption(ok) {
  if (!ok) {
    throw new TypeError('Invalid command or profile');
  }
}
function validateTokens(args) {
  const seen = new Set();
  for (const arg of args) {
    if (arg.startsWith('-') && !/^-\d+$/.test(arg)) {
      const key = arg.split('=')[0].slice(2);
      requireOption(arg.startsWith('--') && options.has(key) && !seen.has(key));
      requireOption(!flags.includes(key) || arg === `--${key}`);
      seen.add(key);
    }
  }
  return seen;
}
function offlineOptions(parsed, supplied, required) {
  const allowed = new Set([...required, 'format']);
  if (required.includes('confirm')) {
    allowed.add('dry-run');
    allowed.add('write');
  }
  for (const key of supplied) {
    requireOption(allowed.has(key));
  }
  if (required.includes('checksum')) {
    requireOption(/^[0-9a-f]{64}$/u.test(parsed.checksum ?? ''));
  }
}
export function argumentsOf(args) {
  const supplied = validateTokens(args);
  const parsed = makeConfig({
    argv: ['node', 'anygram', ...args],
    includePositionals: true,
    lenv: { enabled: false },
    env: {},
    yargs: ({ yargs }) =>
      yargs
        .exitProcess(false)
        .help(false)
        .version(false)
        .showHelpOnFail(false)
        .fail(() => requireOption(false))
        .string(strings)
        .boolean(flags)
        .strictOptions()
        .parserConfiguration({
          'parse-numbers': false,
          'parse-positional-numbers': false,
        }),
  });
  const command = parsed.help ? 'help' : parsed.positionals.join(' ') || 'help';
  requireOption(Object.hasOwn(commands, command));
  const [role, ...required] = commandOptions(command, parsed);
  const format = parsed.format ?? 'lino';
  requireOption(['lino', 'json'].includes(format));
  requireOption(!parsed.write || !parsed.dryRun);
  requireOption(backends.includes(parsed.backend ?? 'native'));
  if (role === 'offline') {
    offlineOptions(parsed, supplied, required);
  } else if (role !== 'any') {
    requireOption(
      parsed.directory === undefined && parsed.checksum === undefined
    );
    requireOption(/^[a-z][a-z0-9-]{0,62}$/.test(parsed.account ?? ''));
  }
  return validate(
    { ...parsed, command, format, role, explicitFormat: !!parsed.format },
    required
  );
}
function commandOptions(command, parsed) {
  if (command === 'dialogs' && parsed.backend?.startsWith('web-')) {
    requireOption(!parsed.stream && parsed.limit === undefined);
    return ['user', 'chat'];
  }
  if (parsed.stream) {
    requireOption(['listen', 'history', 'dialogs'].includes(command));
  }
  if (parsed.batches !== undefined) {
    requireOption(command === 'listen' && !parsed.once && parsed.stream);
    requireOption(/^(?:[1-9]\d?|100)$/.test(parsed.batches));
    return ['bot', 'confirm'];
  }
  if (command !== 'download') {
    return commands[command];
  }
  if (parsed.file !== undefined) {
    requireOption(parsed.chat === undefined && parsed.message === undefined);
    return ['bot', 'write', 'output', 'file'];
  }
  return ['user', 'write', 'output', 'chat', 'message'];
}
function validate(o, required) {
  const mutation = required.includes('confirm') || required.includes('write');
  if (mutation && !o.dryRun) {
    requireOption(o.write === true);
    if (required.includes('confirm')) {
      requireOption(o.confirm === true);
    }
  }
  requireOption(o.url === undefined || o.command === 'webhook set');
  if (o.stdin) {
    requireOption(!o.text && required.includes('text'));
  }
  for (const field of required) {
    if (
      !['confirm', 'write'].includes(field) &&
      !(field === 'text' && o.stdin)
    ) {
      requireOption(o[field]);
    }
  }
  return validateValues(o, mutation);
}
function validateValues(o, mutation) {
  if (o.message !== undefined) {
    requireOption(
      /^[1-9]\d*$/.test(o.message) && serverMessageId(Number(o.message))
    );
  }
  if (o.chat) {
    requireOption(/^@[a-zA-Z0-9_]+$/.test(o.chat) || identifier(o.chat));
  }
  const limit = Number(o.limit ?? 20);
  requireOption(Number.isInteger(limit) && limit >= 1 && limit <= 100);
  return {
    ...o,
    mutation,
    limit,
    message: o.message === undefined ? undefined : Number(o.message),
  };
}

// Only @-prefixed names declare aliases. Ordinary references stay scalar.
// Validate the restricted profile grammar before the general Lino parser.
function profileLinks(text) {
  requireOption(
    /^(?:@[a-z][a-z0-9-]*: [A-Za-z0-9_-]+\r?\n)*anygram(?:\r?\n {2}[a-z]+ @?[A-Za-z0-9_-]+)+\r?\n?$/.test(
      text
    )
  );
  const rules = {
    'unused-definition': 'error',
    'duplicate-definition': 'error',
  };
  requireOption(checkDocument(text, { rules }).length === 0);
  const parsed = new Parser().parse(text);
  const aliases = new Map();
  for (const link of parsed) {
    if (link.id) {
      aliases.set(link.id, link.values[0].id);
    }
  }
  const [root, ...links] = parsed.slice(aliases.size);
  requireOption(root?.values[0]?.id === 'anygram');
  return links.map((link) => {
    const [key, raw] = link.values[1].values.map((v) => v.id);
    const value = raw.startsWith('@') ? aliases.get(raw) : raw;
    requireOption(value);
    return [key, value];
  });
}

export function profileTree(text) {
  const profile = {};
  for (const [key, value] of profileLinks(text)) {
    requireOption(
      ['account', 'role', 'backend', 'format', 'identity'].includes(key) &&
        !Object.hasOwn(profile, key)
    );
    profile[key] = value;
  }
  requireOption(
    backends.includes(profile.backend) &&
      (!botSdkNames.includes(profile.backend) || profile.role === 'bot') &&
      ['json', 'lino'].includes(profile.format ?? 'lino')
  );
  if (profile.identity !== undefined) {
    requireOption(positive(profile.identity));
    if (profile.role === 'bot') {
      requireOption(validBotId(Number(profile.identity)));
    }
  }
  return profile;
}
