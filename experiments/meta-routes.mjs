// Test the original dispatcher up to the handler boundary. No app credentials,
// file uploads, real origin checks or Telegram effects are involved.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { endpoints, router } from './meta-operations.mjs';
import {
  repo,
  revision,
  root,
  select,
  source,
  workspace,
} from './meta-source.mjs';

async function setup(install) {
  await install(
    'sources/telegram-accounts.js',
    await select('sources/telegram-accounts.js', [
      'MAX_ACCOUNTS_PREMIUM',
      'accountSlot',
    ])
  );
  await install(
    'server/telegram-extras.js',
    await select('server/telegram-extras.js', [
      'scopedContext',
      'unreadOfStore',
    ])
  );
  const page = 'web/telegram-account-scope.js';
  const { scopedUrl } = await import(await install(page, await source(page)));
  const scope = 'server/account-scope.js';
  const { accountScope } = await import(
    await install(scope, await source(scope))
  );
  const accounts = 'server/routes-telegram-accounts.js';
  await install(
    accounts,
    `
    import {accountSlot} from '../sources/telegram-accounts.js';
    import {unreadOfStore} from './telegram-extras.js';
    ${await select(accounts, ['OWN', 'EXTRA_ROUTES', 'BAD', 'NO_ACCOUNT', 'UNSUPPORTED', 'resolveAccount', 'storeDialogs'])}`
  );
  const api = await import(
    await install(
      router,
      `
    import {resolveAccount} from './routes-telegram-accounts.js';
    export const POSTS = Object.create(null);
    export const ALL_GETS = Object.create(null);
    const readBody = req => req.body;
    const isTrustedMutation = req => req.trusted;
    const classifyOrigin = req => req.trusted ? 'allowed' : 'denied';
    const NO_TELEGRAM = 'disabled', MAX_UPLOAD = 64;
    const telegramStatusResponse = account => account.record('status');
    const json = (res,status,body) => { res.answer=[status,body]; };
    const bodyFailure = () => true;
    ${await select(router, ['PREFIX', 'dispatch', 'handleUpload', 'handleTelegramRoutes'])}`
    )
  );
  return { ...api, accountScope, scopedUrl };
}

function fixture() {
  const calls = [];
  const account = (slot) => ({
    record(name) {
      calls.push([name, slot]);
      return slot;
    },
    receiveUpload() {
      return this.record('upload');
    },
  });
  const home = account(1);
  const extra = account(2);
  const entry = {
    account: extra,
    store: {},
    replies: {},
    knowledge: {},
    chatIndex: { heads: () => [{ chat: '-123', body: 'only extra' }] },
    own: { get: () => ({ unreadCount: 2 }), query: () => [{ unreadCount: 2 }] },
  };
  const ctx = {
    telegramAccount: home,
    telegramStore: {},
    telegramExtras: {
      start: (slot) => (slot === 2 ? entry : null),
      get: (slot) => (slot === 2 ? entry : null),
    },
    telegramAccounts: { resolve: (slot) => (slot === 5 ? account(5) : null) },
  };
  return { ctx, entry, calls };
}

function recordHandlers(api) {
  for (const { name, verb } of endpoints) {
    if (verb === 'GET') {
      api.ALL_GETS[name] = (account, req, res) => {
        res.answer = [200, account.record(name)];
        return true;
      };
    } else if (name === 'accounts-dialogs') {
      api.POSTS[name] = async (account) => {
        if (account.dialogs) {
          const { dialogs, unread } = await account.dialogs();
          assert.equal(dialogs[0].text, 'only extra');
          assert.equal(unread, 2);
          return [200, 'stored'];
        }
        return [200, account.record(name)];
      };
    } else {
      api.POSTS[name] = (account) => [200, account.record(name)];
    }
  }
}

function expectedStatus(outcome) {
  if (outcome === 'unhandled') {
    return 0;
  }
  if (typeof outcome === 'number' || ['disabled', 'stored'].includes(outcome)) {
    return 200;
  }
  return Number(outcome.slice(0, 3));
}

async function probe(api, { name, verb }, options, expected) {
  const { ctx, entry, calls } = fixture();
  if (options.disabled) {
    delete ctx.telegramAccount;
  }
  const path = `/api/telegram/${name}`;
  const url = new globalThis.URL(path, 'http://local.invalid');
  if (options.query !== undefined) {
    url.searchParams.set('telegramAccount', options.query);
  }
  const headers = {
    'content-type': options.type ?? 'application/octet-stream',
    'content-length': options.size ?? '1',
  };
  if (options.header) {
    headers['x-telegram-account'] = options.header;
  }
  const req = {
    method: verb,
    url: url.href,
    headers,
    trusted: !options.denied,
    body: { account: options.body },
  };
  const scope = await api.accountScope(req, url, path, ctx);
  if (scope.ctx) {
    assert.equal(scope.ctx.telegramAccount, entry.account);
    assert.equal(scope.ctx.telegramStore, entry.store);
    assert.equal(scope.store, entry.store);
    assert.equal(scope.ctx.telegramExtras, null);
    assert.equal(scope.ctx.telegramAccounts, null);
  }
  const res = {};
  const handled =
    scope.refuse ||
    (await api.handleTelegramRoutes(req, res, path, scope.ctx ?? ctx));
  const [status, answer] = scope.refuse ?? res.answer ?? [0, 'unhandled'];
  const result =
    status >= 400 ? `${status}-${answer.code ?? 'denied'}` : answer;
  const label = JSON.stringify({ verb, name, options });
  assert.equal(result, expected, label);
  assert.equal(Boolean(handled), expected !== 'unhandled', label);
  assert.equal(status, expectedStatus(expected), label);
  assert.deepEqual(
    calls,
    typeof expected === 'number' ? [[name, expected]] : [],
    label
  );
  return result;
}

const unsupported = '400-unsupported-account';
const bad = '400-bad-request';
const absent = '404-no-account';
async function cases(api, endpoint) {
  const { name, verb, path, line } = endpoint;
  const global = /^accounts(-|$)/.test(name);
  const dialogs = name === 'accounts-dialogs';
  const primary = dialogs ? unsupported : 1;
  const check = (options, expected) => probe(api, endpoint, options, expected);
  const url = `/api/telegram/${name}`;
  assert.equal(
    api.scopedUrl(url, verb, 2),
    global ? url : `${url}?telegramAccount=2`
  );
  const outcomes = [
    await check({}, primary),
    await check({ query: 2 }, global ? unsupported : 2),
    await check({ query: 2, header: '1' }, primary),
    await check({ query: 1, header: '2' }, global ? unsupported : 2),
    await check({ query: 6 }, bad),
    await check({ query: 3 }, global ? unsupported : absent),
    await check(
      { disabled: true },
      name === 'status' ? 'disabled' : 'unhandled'
    ),
  ];
  if (verb === 'POST') {
    outcomes.push(await check({ denied: true }, '403-denied'));
    if (name === 'upload') {
      await check({ type: 'text/plain' }, '403-denied');
      await check({ size: '65' }, '413-too-large');
    } else {
      const expected = dialogs
        ? ['stored', 5, absent, bad]
        : global
          ? [1, 1, 1, 1]
          : [unsupported, unsupported, unsupported, bad];
      for (const [i, body] of [2, 5, 3, 0].entries()) {
        outcomes.push(await check({ body }, expected[i]));
      }
    }
  }
  return `  route ${verb} ${name} js/src/${path} ${line} (${outcomes.join(' ')}) telegram-unverified`;
}

await workspace(async (install) => {
  const api = await setup(install);
  recordHandlers(api);
  const lines = [
    `dispatch 1 ${repo} ${revision}`,
    '  columns primary query2 header1 header2 invalid missing disabled',
    '  post denied',
    '  json body2 body5 body3 invalid-body',
  ];
  for (const endpoint of endpoints) {
    lines.push(await cases(api, endpoint));
  }
  const path = `${root}/route-cases.lino`;
  const text = `${lines.join('\n')}\n`;
  if (process.argv.includes('--write')) {
    await writeFile(path, text);
  } else {
    assert.equal((await readFile(path, 'utf8')).replaceAll('\r\n', '\n'), text);
  }
  console.log(endpoints.length, 'account dispatch contracts checked');
});
