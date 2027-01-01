// Adapt the short-lived clients used by Meta Sovereign's login controllers
// and extra-account previews. The host owns consent, sessions and slot policy.
import { Api, Session } from '../src/index.js';
import { positive } from '../src/telegram-id.js';

function check(ok) {
  if (!ok) {
    throw new Error('Unverified Telegram login');
  }
}

function portable(value) {
  check(typeof value === 'string' && value.length > 0 && value.length <= 8192);
  const session = new Session(value);
  const { dc, authKey, test } = session.options();
  check(!test && authKey?.length === 256);
  // Never dial an address supplied by an imported session.
  return new Session({ dc, authKey }).save('gramjs');
}

function safeFailure(error) {
  const name = error?.type ?? error?.errorMessage ?? error?.message;
  const code = [
    'SESSION_PASSWORD_NEEDED',
    'PASSWORD_HASH_INVALID',
    'PHONE_CODE_INVALID',
    'PHONE_CODE_EXPIRED',
    'AUTH_KEY_UNREGISTERED',
  ].includes(name)
    ? name
    : 'LOGIN_FAILED';
  return Object.assign(new Error(code), { errorMessage: code, code });
}

async function guarded(task) {
  try {
    return await task();
  } catch (error) {
    throw safeFailure(error);
  }
}

function events(backend) {
  const handlers = new Set();
  return {
    add(callback) {
      if (backend.addEventHandler && backend.removeEventHandler) {
        handlers.add(callback);
        backend.addEventHandler(callback);
      }
    },
    close() {
      for (const handler of handlers) {
        backend.removeEventHandler(handler);
      }
      handlers.clear();
    },
  };
}

function qr(client, style, backend, remember, controller) {
  let dc;
  return {
    _switchDC: (next) =>
      guarded(async () => {
        check(Number.isInteger(next) && next > 0 && next <= 5);
        if (backend._switchDC) {
          await backend._switchDC(next);
        } else {
          dc = next;
        }
      }),
    invoke: (request) =>
      guarded(async () => {
        const { signal } = controller;
        signal.throwIfAborted();
        const importing = request.className === 'auth.ImportLoginToken';
        check(importing || request.className === 'auth.ExportLoginToken');
        const options =
          importing && dc ? { dc, migrate: true, signal } : { signal };
        dc = undefined;
        const answer = await client[style].invoke(request, options);
        if (answer?.className === 'auth.LoginTokenSuccess') {
          await remember(answer.authorization?.user);
        }
        signal.throwIfAborted();
        return answer;
      }),
    signInWithPassword: (credentials, options) =>
      guarded(async () => {
        controller.signal.throwIfAborted();
        let user;
        if (backend.signInWithPassword) {
          user = await backend.signInWithPassword(credentials, {
            ...options,
            onError: (error) => options.onError(safeFailure(error)),
          });
        } else {
          const password = await options.password();
          controller.signal.throwIfAborted();
          user = (await backend.checkPassword(password)).user;
        }
        await remember(user);
        return user;
      }),
  };
}

const revoke = Symbol('revoke');

function bridge({ client, style, restored, authorize }) {
  const backend = client.backend();
  const controller = new globalThis.AbortController();
  const { signal } = controller;
  const subscriptions = events(backend);
  let saved, identity, closing;
  async function permit(action, user) {
    signal.throwIfAborted();
    const id = String(user?.id);
    check(user && !user.bot && !user.deleted && positive(id));
    check(typeof user.id !== 'number' || Number.isSafeInteger(user.id));
    check(!identity || identity === id);
    check((await authorize({ action, id, restored })) === true);
    signal.throwIfAborted();
    identity = id;
    return user;
  }
  async function remember(user) {
    await permit('login', user);
    const value = await (backend.saveSession
      ? backend.saveSession()
      : backend.session.save());
    signal.throwIfAborted();
    saved = portable(value);
    return user;
  }
  const self = () => client[style].getMe({ signal });
  const disconnect = () => {
    controller.abort();
    saved = undefined;
    closing ??= guarded(async () => {
      try {
        subscriptions.close();
      } finally {
        await client.disconnect();
      }
    });
    return closing;
  };
  const login = qr(client, style, backend, remember, controller);
  const connected = () =>
    guarded(async () => {
      try {
        await client.connect({ signal });
        if (restored) {
          await permit('identify', await self());
        }
      } catch (error) {
        await disconnect();
        throw error;
      }
    });
  return {
    connect: connected,
    disconnect,
    getMe: () =>
      guarded(async () =>
        restored ? permit('identify', await self()) : remember(await self())
      ),
    ...(restored
      ? {
          getDialogs: (options) =>
            guarded(async () => {
              await permit('dialogs', await self());
              return client[style].getDialogs({ ...options, signal });
            }),
          [revoke]: (expected, claim) =>
            guarded(async () => {
              const user = await permit('logout', await self());
              check(String(user.id) === expected);
              check((await claim()) === true);
              signal.throwIfAborted();
              const result = await client[style].invoke(new Api.auth.LogOut(), {
                signal,
              });
              check(result?.className === 'auth.LoggedOut');
            }),
        }
      : {
          ...login,
          addEventHandler: subscriptions.add,
          start: (options) =>
            guarded(() =>
              client.start({
                ...options,
                signal,
                onError: (error) => options.onError(safeFailure(error)),
              })
            ),
          session: {
            save() {
              check(saved && !signal.aborted);
              return saved;
            },
          },
        }),
  };
}

export function metaUserFactory({ open, authorize, style = 'gramjs' }) {
  check(['gramjs', 'teleproto'].includes(style));
  return ({ apiId, apiHash, session = '' }) =>
    guarded(async () => {
      check(typeof session === 'string' && /^\d{1,10}$/.test(String(apiId)));
      check(Number(apiId) > 0 && Number(apiId) <= 0x7fffffff);
      check(
        typeof apiHash === 'string' &&
          apiHash.length > 0 &&
          apiHash.length <= 128
      );
      const restored = session !== '';
      check((await authorize({ action: 'open', restored })) === true);
      const client = await open({
        apiId: Number(apiId),
        apiHash,
        session: restored ? portable(session) : '',
      });
      try {
        check(
          client.selected &&
            client
              .capabilities()
              .some(
                (item) =>
                  item.name === client.selected && item.protocol === 'mtproto'
              )
        );
        return bridge({ client, style, restored, authorize });
      } catch (error) {
        await client?.disconnect?.();
        throw error;
      }
    });
}

// Run under the application's exclusive slot lock. The original revoke()
// swallows transport failures, which would let the route delete local state.
export function metaLogout({
  logout,
  readSlotCredentials,
  profileId,
  clientFactory,
  authorize,
  claim,
}) {
  return (ctx, slot, id) =>
    guarded(async () => {
      check(Number.isInteger(slot) && slot >= 2 && slot <= 5 && positive(id));
      const store = ctx.telegramStore;
      const credentials = await readSlotCredentials(store, slot);
      const verify = async () => {
        const profile = await store.get(profileId(slot));
        const current = await readSlotCredentials(store, slot);
        check(
          profile?.slot === slot &&
            profile.accountId === id &&
            credentials?.session &&
            current?.session === credentials.session
        );
      };
      await verify();
      const action = Object.freeze({ action: 'logout', slot, id });
      check((await authorize(action)) === true);
      const accounts = {
        async revoke(selected) {
          check(selected === slot);
          await ctx.telegramAccounts.drop(slot);
          await verify();
          const client = await clientFactory(credentials);
          try {
            await client.connect();
            await client[revoke](id, async () => {
              await verify();
              return (await authorize(action)) === true && claim(action);
            });
            await verify();
          } finally {
            await client.disconnect();
          }
        },
      };
      return logout(
        {},
        { account: slot },
        { ...ctx, telegramAccounts: accounts }
      );
    });
}
