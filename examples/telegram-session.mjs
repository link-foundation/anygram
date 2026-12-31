// Read an existing private session without prompting or replacing its contents.
import { isAbsolute } from 'node:path';
import { Api, createClient } from '../src/index.js';
import { PrivateSessionStore } from '../src/private-session.js';
import { positive } from '../src/telegram-id.js';
import { samePeerId } from '../src/account-message-id.js';

export function checkOwner(me, account) {
  if (
    me?.className !== 'User' ||
    me.self !== true ||
    me.bot ||
    !positive(account) ||
    !samePeerId(me.id, account)
  ) {
    throw new TypeError('Unexpected Telegram account');
  }
}

function profile({ apiId, apiHash, path, account, backend, style }) {
  if (
    !Number.isInteger(apiId) ||
    apiId < 1 ||
    apiId > 0x7fffffff ||
    typeof apiHash !== 'string' ||
    !apiHash.trim()
  ) {
    throw new TypeError('Invalid application credentials');
  }
  if (
    !positive(account) ||
    !isAbsolute(path) ||
    !['native', 'gramjs', 'teleproto'].includes(backend) ||
    !['gramjs', 'teleproto'].includes(style)
  ) {
    throw new TypeError('Invalid Telegram profile');
  }
}

export async function withTelegramAccount(
  {
    apiId,
    apiHash,
    path,
    account,
    backend,
    style,
    signal,
    create = createClient,
    store,
  },
  run
) {
  signal?.throwIfAborted();
  profile({ apiId, apiHash, path, account, backend, style });
  if (typeof run !== 'function') {
    throw new TypeError('Missing Telegram operation');
  }
  const session = await new PrivateSessionStore(path).load({ signal });
  if (!session) {
    throw new TypeError('Missing Telegram session');
  }
  signal?.throwIfAborted();
  const native = backend === 'native';
  const owner = await create({
    apiId,
    apiHash,
    session,
    backend,
    native,
    libraries: native ? [] : [backend],
    durability: { account: `user/${account}`, backend, store },
  });
  return owner.withConnection(
    async (scoped) => {
      const client = scoped[style];
      checkOwner(await client.getMe({ signal }), account);
      signal?.throwIfAborted();
      return run({ client, Api, scoped, style, account, signal });
    },
    { signal }
  );
}
