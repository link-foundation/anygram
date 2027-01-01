// Install in one authenticated Meta Sovereign account. The application owns
// the scan, consent, preview expiry, persistent outbox and shutdown lifecycle.
import { Api } from '../src/index.js';
import { positive } from '../src/telegram-id.js';
import {
  exact,
  inputPeer,
  requireMatch,
  resolveUsername,
} from './meta-account.mjs';

export function metaUsers(host) {
  const { client, userId, style, createChatUsers, store } = host;
  requireMatch(positive(userId) && ['gramjs', 'teleproto'].includes(style));
  const transport = client[style];
  async function permit(action, detail = {}) {
    requireMatch(
      (await host.authorize({ client, userId, action, ...detail })) === true
    );
  }
  async function identity() {
    await permit('identity');
    const me = await transport.getMe();
    requireMatch(
      me?.className === 'User' && !me.bot && exact(me.id) === userId
    );
    return me;
  }
  async function input(id) {
    const peer = await transport.getInputEntity(id);
    return inputPeer(exact(id), peer);
  }
  // A participant from a past scan may since have become ineligible. A
  // cached entity is insufficient for the controller's pre-write recheck.
  async function fresh(id) {
    const peer = await input(id);
    const users = await transport.invoke(
      new Api.users.GetUsers({
        id: [
          new Api.InputUser({
            userId: peer.userId,
            accessHash: peer.accessHash,
          }),
        ],
      })
    );
    requireMatch(
      users.length === 1 &&
        users[0].className === 'User' &&
        !users[0].min &&
        exact(users[0].id) === exact(id)
    );
    return users[0];
  }
  async function* scan(action, entity, options) {
    const prefix = { Channel: '-100', Chat: '-', User: '' }[entity.className];
    requireMatch(typeof prefix === 'string');
    const id = prefix + exact(entity.id);
    const iterator = transport[action](entity, options)[Symbol.asyncIterator]();
    try {
      for (;;) {
        await permit(action, { id });
        const result = await iterator.next();
        if (result.done) {
          return;
        }
        yield result.value;
      }
    } finally {
      await iterator.return?.();
    }
  }
  const scoped = {
    getMe: identity,
    async getInputEntity(id) {
      await permit('resolve', { id: exact(id) });
      return input(id);
    },
    async getEntity(value) {
      await permit('resolve', { id: String(value) });
      if (typeof value === 'bigint' && value > 0n) {
        return fresh(value);
      }
      if (String(value).startsWith('@')) {
        return resolveUsername(transport, value);
      }
      const entity = await transport.getEntity(value);
      const prefix = { Channel: '-100', Chat: '-' }[entity.className];
      requireMatch(prefix && prefix + exact(entity.id) === exact(value));
      return entity;
    },
    iterParticipants: (entity, options) =>
      scan('iterParticipants', entity, options),
    iterMessages: (entity, options) => scan('iterMessages', entity, options),
    async invoke(request) {
      requireMatch(
        request.className === 'contacts.AddContact' && request.phone === ''
      );
      const id = exact(request.id.userId);
      requireMatch(positive(id) && id !== userId);
      try {
        await identity();
        await permit('add', {
          id,
          firstName: request.firstName,
          lastName: request.lastName,
          sharePhone: request.addPhonePrivacyException,
        });
      } catch {
        // No contact RPC has started. Signal a definite local refusal to
        // the original controller without forwarding an authorization error.
        throw Object.assign(new Error('Contact change denied'), {
          errorMessage: 'CONTACT_CHANGE_DENIED',
        });
      }
      const result = await transport.invoke(request);
      // An Updates envelope alone cannot identify the changed contact.
      // Any failure after submission must leave the outbox uncertain.
      try {
        await identity();
        await permit('resolve', { id });
        requireMatch((await fresh(BigInt(id))).contact === true);
      } catch {
        throw new Error('Unverified contact change');
      }
      return result;
    },
  };
  const env = {
    store,
    queue: host.queue,
    sleep: host.sleep,
    importer: () => ({ Api, helpers: { returnBigInt: BigInt } }),
  };
  const actions = createChatUsers(
    env,
    {
      userClient: async () => {
        await identity();
        return scoped;
      },
    },
    { now: host.now }
  );
  const run = async (method, body) => {
    const snapshot = globalThis.structuredClone(body);
    await permit(method, { body: globalThis.structuredClone(snapshot) });
    return actions[method](snapshot);
  };
  return {
    chatUsersStart: (body) => run('chatUsersStart', body),
    chatUsersStatus: (body) => run('chatUsersStatus', body),
    chatUsersCancel: () => actions.chatUsersCancel(),
    chatUsersContactsPreview: (body) => run('chatUsersContactsPreview', body),
    chatUsersContactsApply: (body) => run('chatUsersContactsApply', body),
    close: () => env.chatUsersStop(),
  };
}
