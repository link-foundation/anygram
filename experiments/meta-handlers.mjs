// Contract at the Meta Sovereign HTTP/account boundary. This is not a
// Telegram transport and does not imply the account operation is supported.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { Parser } from 'links-notation';
import { handlers } from './meta-dependencies.mjs';
import { verifyDrafts } from './meta-drafts.mjs';
import { endpoints } from './meta-operations.mjs';
import { root, repo, revision, workspace } from './meta-source.mjs';

const header = `1 ${repo} ${revision}`;
const input = await readFile(`${root}/route-requests.lino`, 'utf8');
const [tree, ...rows] = new Parser().parse(input);
const fields = tree.values;
assert.equal(fields.length, 4);
assert.equal(
  fields
    .slice(0, 4)
    .map((item) => item.id)
    .join(' '),
  `requests ${header}`
);
const entries = rows.map(({ values: [, row] }) => {
  assert.equal(row.values.length, 5);
  const [tag, verb, name, method, json] = row.values.map((item) => item.id);
  assert.equal(tag, 'request');
  assert.match(method, /^[a-z][a-zA-Z0-9]+$/);
  return { verb, name, method, body: JSON.parse(json) };
});
assert.deepEqual(
  entries.map(({ verb, name }) => [verb, name]),
  endpoints.map(({ verb, name }) => [verb, name])
);
const sample = Buffer.of(1, 2, 3);
function host({ method }, mode, observed) {
  const missing = mode === 'missing';
  function action(...args) {
    if (method === 'receiveUpload') {
      args.shift();
    }
    if (method === 'watch') {
      args.length = 0;
    }
    observed.push(args);
    if (mode === 'flood') {
      throw Object.assign(new Error('flood'), {
        code: 'flood-wait',
        retryAfter: 7,
      });
    }
    if (method === 'watch') {
      return () => observed.push(['closed']);
    }
    if (method === 'homeUnread') {
      return mode === 'refused' ? null : 3;
    }
    if (mode === 'refused') {
      return { ok: false, code: 'forbidden' };
    }
    return {
      ok: true,
      buffer: sample,
      bytes: sample,
      mimeType: 'image/png',
      id: '23',
    };
  }
  const account = Object.create(null);
  if (method === 'searchTag' && !missing) {
    account.searchChat = () => assert.fail('unexpected chat search');
  }
  const extras = { get: () => null, remove() {}, stopSlot() {} };
  const accounts = { resolve: (slot) => (slot === 2 ? account : null) };
  if (!missing) {
    if (['watch', 'homeUnread'].includes(method)) {
      extras[method] = action;
    } else if (method === 'revoke') {
      accounts.revoke = action;
    } else if (method === 'accountMe') {
      account[method] = () => Promise.resolve(action());
    } else {
      account[method] = action;
    }
  }
  return {
    telegramAccount: account,
    telegramExtras: extras,
    telegramAccounts: accounts,
    telegramStore: { get: () => null },
    passcode: { locked: () => method === 'watch' && mode === 'refused' },
  };
}

function channel({ verb, name, body }, trusted) {
  const upload = name === 'upload';
  const path = `/api/telegram/${name}`;
  const query =
    upload || verb === 'GET' ? `?${new globalThis.URLSearchParams(body)}` : '';
  const headers = {
    'sec-fetch-site': trusted ? 'same-origin' : 'cross-site',
    'content-type': upload ? 'application/octet-stream' : 'application/json',
  };
  const req = Object.assign(new EventEmitter(), {
    method: verb,
    headers,
    url: path + query,
    trusted,
    body: globalThis.structuredClone(body),
  });
  const res = Object.assign(new EventEmitter(), {
    setHeader(key, value) {
      if (key === 'retry-after') {
        this.retry = value;
      }
    },
    writeHead(status) {
      this.answer = [status, 'stream'];
    },
    write() {},
    end(data) {
      this.answer[1] = data;
    },
  });
  return { req, res, path };
}

function kind(value) {
  if (value === undefined) {
    return 'empty';
  }
  if (Buffer.isBuffer(value)) {
    assert.deepEqual(value, sample);
    return 'bytes';
  }
  if (typeof value === 'string') {
    return value === 'stream' ? 'stream' : 'text';
  }
  if (value?.code) {
    return value.code;
  }
  return value?.ok === true ? 'ok' : value?.ok === false ? 'failed' : 'other';
}

async function execute(api, row, mode) {
  const observed = [];
  const { req, res, path } = channel(row, mode !== 'cross');
  try {
    const ctx = host(row, mode, observed);
    await api.handleTelegramRoutes(req, res, path, ctx);
  } finally {
    req.emit('close');
  }
  const [status, value] = res.answer;
  if (row.verb === 'POST' && mode === 'cross') {
    assert.equal(status, 403, row.name);
    assert.deepEqual(observed, [], row.name);
  }
  if (mode === 'allowed') {
    assert.equal(status, 200, row.name);
    assert.equal(observed.length, row.method === 'watch' ? 2 : 1, row.name);
    if (row.method === 'watch') {
      assert.deepEqual(observed[1], ['closed']);
    }
  }
  if (status === 429) {
    assert.equal(res.retry, '7');
    assert.equal(value.retryAfter, 7);
  }
  return {
    outcome: `${status}-${kind(value)}-${observed.length}`,
    args: observed[0],
  };
}
async function policy(api, row, mode) {
  const observed = [];
  const { req, res, path } = channel(row, mode !== 'cross');
  const ctx = host(row, 'allowed', observed);
  const checks = [];
  if (mode !== 'absent') {
    ctx.authorizeTelegram = (selection) => {
      checks.push(selection);
      if (mode === 'error') {
        throw new Error('fixture');
      }
      if (mode === 'changed') {
        ctx.telegramAccount = {};
      }
      if (mode === 'truthy') {
        return 'yes';
      }
      return mode !== 'denied';
    };
  }
  if (mode !== 'no-logout') {
    ctx.logoutTelegram = (selected, slot) => {
      assert.equal(selected, ctx);
      observed.push([slot]);
      if (mode === 'lost') {
        throw new Error('fixture');
      }
      return [200, { ok: true }];
    };
  }
  try {
    await api.handleTelegramRoutes(req, res, path, ctx);
  } finally {
    req.emit('close');
  }
  const [status, value] = res.answer;
  const expected = mode === 'allowed' ? 200 : mode === 'lost' ? 409 : 403;
  assert.equal(status, expected, `${row.name} ${mode}`);
  if (mode === 'cross' || mode === 'absent') {
    assert.deepEqual(checks, []);
  } else {
    assert.equal(checks.length, 1);
    const { name, url, body, account, method } = checks[0];
    assert.equal(name, row.name);
    assert.equal(method, row.verb);
    assert.equal(url, req.url);
    if (mode !== 'changed') {
      assert.equal(account, ctx.telegramAccount);
    }
    assert.deepEqual(
      body,
      row.verb === 'GET' || row.name === 'upload' ? undefined : row.body
    );
  }
  if (expected === 403) {
    assert.deepEqual(observed, [], row.name);
  } else if (expected === 409) {
    assert.deepEqual(value, { ok: false, code: 'logout-unverified' });
    assert.deepEqual(observed, [[2]]);
  }
  return observed;
}
const output = [
  `handlers ${header}`,
  '  columns verb route method allowed missing refused flood cross arguments',
];
const modes = ['allowed', 'missing', 'refused', 'flood', 'cross'];
await workspace(async (install) => {
  const { original: api, migrated } = await handlers(install);
  await verifyDrafts(api, migrated);
  for (const row of entries) {
    const results = [];
    for (const mode of modes) {
      results.push(await execute(api, row, mode));
    }
    for (const mode of [
      'cross',
      'absent',
      'denied',
      'error',
      'truthy',
      'changed',
    ]) {
      await policy(migrated, row, mode);
    }
    if (row.name === 'accounts-logout') {
      await policy(migrated, row, 'no-logout');
      await policy(migrated, row, 'lost');
    }
    const observed = await policy(migrated, row, 'allowed');
    assert.deepEqual(observed[0], results[0].args, row.name);
    assert.equal(observed.length, row.method === 'watch' ? 2 : 1);
    const args = JSON.stringify(results[0].args, (key, value) =>
      value === undefined ? { absent: true } : value
    );
    assert(!args.includes("'"));
    output.push(
      `  handler ${row.verb} ${row.name} ${row.method} ${results.map((item) => item.outcome).join(' ')} '${args}'`
    );
  }
});
const target = `${root}/route-handlers.lino`;
const data = `${output.join('\n')}\n`;
if (process.argv.includes('--write')) {
  await writeFile(target, data);
}
const expected = (await readFile(target, 'utf8')).trimEnd().split('\n');
assert.equal(output.length, expected.length);
output.forEach((line, index) => assert.equal(line, expected[index]));
console.log(
  entries.length,
  'original handlers with',
  modes.length,
  'account and origin cases each, plus seven migration cases and two logout guards'
);
