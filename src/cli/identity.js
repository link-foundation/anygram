import { checkedBotIdentity } from '../bot-checked.js';
import { positive } from '../telegram-id.js';
import { TelegramError } from '../errors.js';

// Native TL decoding materializes absent flag bits as false.
function signedInUser(me) {
  return (
    me?._ === 'user' &&
    me.self === true &&
    me.bot === false &&
    me.deleted === false &&
    (typeof me.id === 'bigint' || Number.isSafeInteger(me.id)) &&
    positive(String(me.id))
  );
}

export async function checkIdentity(client, { role, identity }, signal) {
  signal.throwIfAborted();
  const me = await client.getMe({ signal });
  signal.throwIfAborted();
  if (role === 'bot') {
    checkedBotIdentity(me);
  }
  if (
    (role === 'user' && !signedInUser(me)) ||
    (identity !== undefined && String(me.id) !== identity)
  ) {
    throw new TelegramError('Unexpected account identity', {
      type: 'ACCOUNT_MISMATCH',
    });
  }
  return me;
}

// Connect and login can issue new session material before getMe runs.
// Publish only after verification, then forward subsequent DC changes.
export function pendingSession(store, session) {
  let staged;
  let verified = false;
  return {
    load: () => session,
    save(value) {
      if (verified) {
        return store.save(value);
      }
      staged = value;
    },
    async accept() {
      if (staged !== undefined) {
        await store.save(staged);
        staged = undefined;
      }
      verified = true;
    },
  };
}
