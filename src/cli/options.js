import { makeConfig } from 'lino-arguments';
import { Parser } from 'links-notation';

const strings = [
  'account',
  'backend',
  'format',
  'chat',
  'text',
  'message',
  'file',
  'output',
  'url',
  'limit',
  'key',
  'topic',
];
const flags = ['once', 'dry-run', 'write', 'confirm', 'help', 'stdin'];
const options = new Set([...strings, ...flags]);
export const commands = {
  help: ['any'],
  doctor: ['any'],
  capabilities: ['any'],
  'auth status': ['both'],
  'auth login': ['user', 'write'],
  'auth logout': ['user', 'confirm'],
  'auth import': ['user', 'confirm'],
  'auth export': ['user', 'confirm'],
  whoami: ['both'],
  inspect: ['user', 'chat', 'message'],
  lookup: ['both', 'chat'],
  dialogs: ['user'],
  history: ['user', 'chat'],
  send: ['both', 'write', 'chat', 'text'],
  reply: ['both', 'write', 'chat', 'text', 'message'],
  edit: ['both', 'write', 'chat', 'message', 'text'],
  delete: ['both', 'confirm', 'chat', 'message'],
  upload: ['both', 'write', 'chat', 'file'],
  download: ['bot', 'write', 'file', 'output'],
  listen: ['bot', 'once'],
  'webhook info': ['bot'],
  'webhook set': ['bot', 'confirm', 'url'],
  'webhook delete': ['bot', 'confirm'],
  limits: ['both'],
  journal: ['both'],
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
}
export function argumentsOf(args) {
  validateTokens(args);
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
  const [role, ...required] = commands[command];
  const format = parsed.format ?? 'lino';
  requireOption(['lino', 'json'].includes(format));
  requireOption(!parsed.write || !parsed.dryRun);
  requireOption(
    ['native', 'web-a', 'web-k'].includes(parsed.backend ?? 'native')
  );
  if (role !== 'any') {
    requireOption(/^[a-z][a-z0-9-]{0,62}$/.test(parsed.account ?? ''));
  }
  return validate(
    { ...parsed, command, format, role, explicitFormat: !!parsed.format },
    required
  );
}
function validate(o, required) {
  const mutation = required.includes('confirm') || required.includes('write');
  if (mutation && !o.dryRun) {
    requireOption(o.write === true);
    if (required.includes('confirm')) {
      requireOption(o.confirm === true);
    }
  }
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
  if (o.message) {
    requireOption(
      /^[1-9]\d*$/.test(o.message) && Number(o.message) <= 2147483647
    );
  }
  if (o.chat) {
    requireOption(/^(?:@[a-zA-Z0-9_]+|-?[1-9]\d{0,18})$/.test(o.chat));
  }
  const limit = Number(o.limit ?? 20);
  requireOption(Number.isInteger(limit) && limit >= 1 && limit <= 100);
  return { ...o, mutation, limit, message: Number(o.message) };
}

// Accept exactly the reference tree documented for private profiles.
export function profileTree(text) {
  requireOption(
    /^anygram(?:\r?\n {2}[a-z]+ [A-Za-z0-9_-]+)+\r?\n?$/.test(text)
  );
  const [root, ...links] = new Parser().parse(text);
  requireOption(root?.values[0]?.id === 'anygram');
  const profile = {};
  for (const link of links) {
    const [key, value] = link.values[1].values.map((v) => v.id);
    requireOption(
      ['account', 'role', 'backend', 'format', 'identity'].includes(key) &&
        !Object.hasOwn(profile, key)
    );
    profile[key] = value;
  }
  requireOption(
    ['native', 'web-a', 'web-k'].includes(profile.backend) &&
      ['json', 'lino'].includes(profile.format ?? 'lino')
  );
  return profile;
}
