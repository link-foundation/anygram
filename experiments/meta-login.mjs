// The pinned login and extra-account controllers run without network access
// after source verification. All inputs, account IDs and sessions are synthetic.
import assert from 'node:assert/strict';
import { Api, Anygram, Session, createAdapter } from '../src/index.js';
import { isolatedJournal } from '../tests/fixtures/durability.js';
import { metaLogout, metaUserFactory } from '../examples/meta-session.mjs';
import { select, source, workspace } from './meta-source.mjs';

async function modules(install) {
  for (const name of ['login-lifecycle', 'phone-login', 'qr-login']) {
    const path = `sources/telegram-${name}.js`;
    await install(path, await source(path));
  }
  const auth = 'sources/telegram-mtproto.js';
  const login = await import(
    await install(
      auth,
      `
    import { createLoginLifetime, loginError } from './telegram-login-lifecycle.js';
    import { startPhoneLogin } from './telegram-phone-login.js';
    import { startQrLogin } from './telegram-qr-login.js';
    ${await select(auth, ['idOf', 'accountOf', 'createTelegramMtproto'])}`
    )
  );
  const extra = 'sources/telegram-accounts.js';
  const slots = await import(
    await install(
      extra,
      `
    ${await select('sources/telegram-stickers.js', ['failureOf'])}
    ${await select(extra, ['MAX_ACCOUNTS', 'MAX_ACCOUNTS_PREMIUM', 'SECRET_NAMES', 'accountSlot', 'namespaceOf', 'secretId', 'profileId', 'secretValue', 'readSlotCredentials', 'extraSlots', 'nextFreeSlot', 'limitFor', 'stamp', 'saveExtraAccount', 'removeExtraAccount', 'CODES', 'meFailure', 'text', 'dialogRow', 'createExtraAccounts'])}`
    )
  );
  const actions = await import(
    await install(
      'server/accounts.js',
      `
    import {accountSlot,extraSlots,limitFor,nextFreeSlot,profileId,removeExtraAccount} from '../sources/telegram-accounts.js';
    ${await select('server/routes-telegram-accounts.js', ['BAD', 'firstAccount', 'listAccounts', 'unreadOfOthers', 'logout', 'ACCOUNTS_POSTS'])}`
    )
  );
  return { ...login, ...slots, ...actions };
}

const config = { apiId: 22, apiHash: 'fixture-hash', phone: 'fixture-phone' };
const session = new Session({ dc: 2, authKey: Buffer.alloc(256, 47) }).save(
  'gramjs'
);
const user = {
  _: 'user',
  id: 9007199254740993n,
  first_name: 'Extra',
  access_hash: 27n,
};
const token = { _: 'auth.loginToken', token: Buffer.of(7, 8), expires: 60 };
const success = {
  _: 'auth.loginTokenSuccess',
  authorization: { _: 'auth.authorization', user },
};
const dialogs = {
  _: 'messages.dialogs',
  dialogs: [
    {
      _: 'dialog',
      peer: { _: 'peerUser', user_id: user.id },
      top_message: 14,
      unread_count: 3,
      notify_settings: { _: 'peerNotifySettings' },
    },
  ],
  users: [user],
  chats: [],
  messages: [
    {
      _: 'message',
      id: 14,
      date: 88,
      peer_id: { _: 'peerUser', user_id: user.id },
      message: 'fixture',
    },
  ],
};

function backend(state) {
  return {
    connect() {
      state.start++;
    },
    disconnect() {
      state.close++;
    },
    saveSession: () => session,
    addEventHandler: (handler) => state.listeners.add(handler),
    removeEventHandler: (handler) => state.listeners.delete(handler),
    async start(input) {
      this.connect();
      assert.equal(await input.phoneNumber(), config.phone);
      if ((await input.phoneCode()) !== 'fixture-code') {
        throw new Error(config.phone);
      }
      if ((await input.password()) !== 'fixture-password') {
        throw new Error(config.apiHash);
      }
    },
    checkPassword(value) {
      assert.equal(value, 'fixture-password');
      return { user };
    },
    call(method, params, options) {
      state.calls.push(method);
      switch (method) {
        case 'users.getUsers':
          return [state.me];
        case 'messages.getDialogs':
          return dialogs;
        case 'auth.logOut':
          if (state.lost) {
            throw new Error(config.apiHash);
          }
          return { _: 'auth.loggedOut' };
        case 'auth.importLoginToken':
          assert.equal(options.dc, 3);
          assert.equal(options.migrate, true);
          assert.deepEqual(Array.from(params.token), [12]);
          return success;
        case 'auth.exportLoginToken': {
          const next = state.tokens.shift();
          if (next instanceof Error) {
            throw next;
          }
          return next;
        }
        default:
          throw new Error('Unexpected call');
      }
    },
  };
}

function setup(app, style) {
  const state = {
    start: 0,
    close: 0,
    calls: [],
    me: user,
    tokens: [],
    listeners: new Set(),
    time: 0,
    logs: [],
    opened: 0,
  };
  const clientFactory = metaUserFactory({
    style,
    authorize: ({ id, action }) =>
      action === 'open'
        ? !state.denied
        : id === String(user.id) && (action !== 'logout' || state.approved),
    open: () => {
      state.opened++;
      return new Anygram({
        backend: 'native',
        durability: isolatedJournal(),
        adapters: [
          createAdapter('native', backend(state), { kind: 'mtproto' }),
        ],
      });
    },
  });
  const controller = app.createTelegramMtproto({
    clientFactory,
    debug: true,
    log: (event) => state.logs.push(event),
    now: () => state.time,
    loadApi: () => Api,
  });
  return { state, controller, clientFactory };
}

function clean(state) {
  assert.equal(state.listeners.size, 0);
  assert.equal(state.start, state.close);
  assert.doesNotMatch(JSON.stringify(state.logs), /fixture|login\?|authKey/);
  assert(!JSON.stringify(state.logs).includes(session));
}

async function phone({ controller, state }) {
  const start = () => controller.createLogin(config);
  const login = await start();
  assert.equal(await login.ready(), 'code');
  await assert.rejects(login.submitPassword('ignored'), { code: 'LOGIN_STEP' });
  await assert.rejects(login.submitCode(''), { code: 'LOGIN_INPUT' });
  assert.equal(await login.submitCode('fixture-code'), 'password');
  assert.equal(await login.submitPassword('fixture-password'), 'done');
  assert.equal(login.account.id, String(user.id));
  assert.equal(login.session === session, true);
  await login.cancel();
  const cancelled = await start();
  await cancelled.ready();
  await cancelled.cancel();
  assert.equal(cancelled.state, 'cancelled');
  assert.equal(cancelled.session, null);
  await assert.rejects(cancelled.submitCode('late'), {
    code: 'LOGIN_CANCELLED',
  });
  const fail = await start();
  await fail.ready();
  await assert.rejects(fail.submitCode('wrong'), { message: 'LOGIN_FAILED' });
  assert.equal(fail.session, null);
  clean(state);
}

async function qr({ controller, state }) {
  const start = () => controller.createQrLogin(config);
  state.tokens.push(
    token,
    { ...token, token: Buffer.of(9) },
    { _: 'auth.loginTokenMigrateTo', dc_id: 3, token: Buffer.of(12) }
  );
  const login = await start();
  assert.equal(login.state, 'qr');
  const first = login.url;
  state.time = 26000;
  assert.equal(await login.status(), 'qr');
  assert.notEqual(login.url, first);
  for (const callback of state.listeners) {
    callback({ className: 'UpdateLoginToken' });
  }
  assert.equal(await login.status(), 'done');
  assert.equal(login.url, null);
  assert.equal(login.account.id, String(user.id));
  assert.equal(login.session === session, true);
  state.tokens.push(new Error('SESSION_PASSWORD_NEEDED'));
  const second = await start();
  assert.equal(second.state, 'password');
  assert.equal(await second.submitPassword('fixture-password'), 'done');
  state.tokens.push(token);
  const cancel = await start();
  await cancel.cancel();
  assert.equal(cancel.state, 'cancelled');
  assert.equal(cancel.url, null);
  assert.equal(cancel.session, null);
  assert.equal(state.tokens.length, 0);
  clean(state);
}

async function identify({ controller, state }) {
  const identifySession = (value) =>
    controller.identify({ ...config, session: value });
  const before = state.opened;
  await assert.rejects(identifySession('x'.repeat(8193)), {
    message: 'LOGIN_FAILED',
  });
  await assert.rejects(identifySession('invalid'), { message: 'LOGIN_FAILED' });
  state.denied = true;
  await assert.rejects(identifySession(session), { message: 'LOGIN_FAILED' });
  state.denied = false;
  await assert.rejects(controller.createLogin({ ...config, apiId: -1 }), {
    message: 'LOGIN_FAILED',
  });
  assert.equal(state.opened, before);
  for (const invalid of [
    { ...user, bot: true },
    { ...user, deleted: true },
    { ...user, id: 55n },
  ]) {
    state.me = invalid;
    await assert.rejects(identifySession(session), { message: 'LOGIN_FAILED' });
  }
  state.me = user;
  assert.equal((await identifySession(session)).id, String(user.id));
  clean(state);
}

async function originalFailure(app, store, record, ctx, posts) {
  // The original action forgets a slot even when revocation failed.
  await app.saveExtraAccount(store, 4, record);
  const failing = app.createExtraAccounts({
    store,
    clientFactory: () => ({
      connect() {},
      invoke() {
        throw new Error('lost');
      },
    }),
    loadApi: () => Api,
  });
  try {
    assert.deepEqual(
      await posts['accounts-logout'](
        {},
        { account: 4 },
        { ...ctx, telegramAccounts: failing }
      ),
      [200, { ok: true, removed: 4 }]
    );
    assert.equal(await failing.resolve(4), null);
  } finally {
    await failing.stop();
  }
}

async function accounts(app, { clientFactory, state }) {
  const links = new Map();
  const store = {
    get: (id) => links.get(id),
    put: (row) => links.set(row.id, row),
    delete: (id) => links.delete(id),
  };
  const home = app.secretId(1, 'user-session');
  store.put({ id: home, value: 'primary' });
  const record = {
    ...config,
    session,
    account: { id: user.id, firstName: 'Extra' },
  };
  await assert.rejects(app.saveExtraAccount(store, 1, record));
  await app.saveExtraAccount(store, 2, record);
  await app.saveExtraAccount(store, 3, { ...record, session: 'other' });
  const service = app.createExtraAccounts({
    store,
    clientFactory,
    loadApi: () => Api,
    now: () => 101,
  });
  const ctx = { telegramStore: store, telegramAccounts: service };
  const posts = app.ACCOUNTS_POSTS;
  try {
    for (const premium of [false, true]) {
      const primary = {
        accountMe: () => Promise.resolve({ ok: true, id: '1', premium }),
      };
      const [status, answer] = await posts.accounts(primary, {}, ctx);
      assert.equal(status, 200);
      assert.equal(answer.limit, premium ? 5 : 3);
      assert.equal(answer.next, premium ? 4 : null);
      assert.deepEqual(
        answer.accounts.map((a) => a.account),
        [1, 2, 3]
      );
      assert(!JSON.stringify(answer).includes(session));
    }
    assert.equal(await service.resolve(4), null);
    const extra = await service.resolve(2);
    const [status, result] = await posts['accounts-dialogs'](extra);
    assert.equal(status, 200);
    assert.equal(result.unread, 3);
    assert.equal(result.dialogs[0].chat, String(user.id));
    assert.equal(result.dialogs[0].date, 88000);
    const before = state.opened;
    assert.deepEqual(await extra.dialogs(), result);
    assert.equal(state.opened, before);
    assert.equal(
      (await posts['accounts-logout']({}, { account: 1 }, ctx))[0],
      400
    );
    await originalFailure(app, store, record, ctx, posts);
    const claimed = new Set();
    const logout = metaLogout({
      ...app,
      logout: posts['accounts-logout'],
      clientFactory,
      authorize: () => state.approved,
      claim: ({ slot }) => {
        if (claimed.has(slot)) {
          return false;
        }
        claimed.add(slot);
        return true;
      },
    });
    const id = String(user.id);
    const denied = (slot = 2, expected = id) =>
      assert.rejects(logout(ctx, slot, expected), { message: 'LOGIN_FAILED' });
    const writes = () =>
      state.calls.filter((method) => method === 'auth.logOut').length;
    await denied();
    state.approved = true;
    await denied(1);
    await denied(2, '33');
    state.me = { ...user, id: 55n };
    await denied();
    state.me = user;
    assert.equal(writes(), 0);
    assert.deepEqual(await app.extraSlots(store), [2, 3]);
    assert.deepEqual(await logout(ctx, 2, id), [200, { ok: true, removed: 4 }]);
    assert.equal(writes(), 1);
    await denied();
    await app.saveExtraAccount(store, 3, record);
    state.lost = true;
    await denied(3);
    await denied(3);
    assert.equal(writes(), 2);
    assert.equal(
      (await app.readSlotCredentials(store, 3)).session === session,
      true
    );
    assert.equal(await service.resolve(2), null);
    assert.equal(store.get(home).value, 'primary');
    assert.deepEqual(await app.extraSlots(store), [3]);
  } finally {
    await service.stop();
  }
  clean(state);
}

await workspace(async (install) => {
  const app = await modules(install);
  for (const style of ['gramjs', 'teleproto']) {
    const test = setup(app, style);
    await phone(test);
    await qr(test);
    await identify(test);
    await accounts(app, test);
    console.log(
      style,
      'phone, QR, identity and extra-account controllers checked'
    );
  }
});
