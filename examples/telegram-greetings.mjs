// Each call consumes one host-approved recipient and effect. No recipient
// discovery, credentials, billing, automatic retries or policy defaults.
import { Api } from '../src/index.js';
import { identifier, positive } from '../src/telegram-id.js';
import { digest } from '../src/journal.js';
import { randomId } from '../src/random.js';
import { beforeSend } from '../src/pacing.js';

function requireScope(ok) {
  if (!ok) {
    throw new TypeError('Unapproved Telegram greeting');
  }
}

function scope(input) {
  const { account, recipient, operation, review, document, expires } = input;
  requireScope(
    positive(account) && positive(recipient) && account !== recipient
  );
  requireScope(typeof review === 'string' && /^[\w-]{1,128}$/.test(review));
  requireScope(Number.isSafeInteger(expires));
  if (operation === 'send-start') {
    requireScope(document === undefined);
  } else {
    requireScope(
      ['message-members', 'send-greeting-sticker'].includes(operation) &&
        positive(document)
    );
  }
  return Object.freeze({
    account,
    recipient,
    operation,
    review,
    document,
    expires,
  });
}

function request(intent, user, sticker, nonce) {
  requireScope(identifier(user.accessHash));
  const peer = new Api.InputPeerUser({
    userId: BigInt(intent.recipient),
    accessHash: BigInt(user.accessHash),
  });
  const fields = { peer, randomId: BigInt(nonce) };
  if (intent.operation === 'send-start') {
    requireScope(user.bot === true && sticker === undefined);
    return new Api.messages.SendMessage({ ...fields, message: '/start' });
  }
  requireScope(
    user.bot === false &&
      sticker?.id === intent.document &&
      identifier(sticker.accessHash)
  );
  const ref = sticker.fileReference;
  requireScope(
    ref instanceof Uint8Array && ref.length > 0 && ref.length <= 4096
  );
  const id = new Api.InputDocument({
    id: BigInt(sticker.id),
    accessHash: BigInt(sticker.accessHash),
    fileReference: Uint8Array.from(ref),
  });
  return new Api.messages.SendMedia({
    ...fields,
    media: new Api.InputMediaDocument({ id }),
    message: '',
  });
}

function evidence(intent, nonce, row) {
  if (
    row?.source !== 'server' ||
    row.pending !== false ||
    row.randomId !== nonce
  ) {
    return false;
  }
  if (
    row.sender !== intent.account ||
    row.recipient !== intent.recipient ||
    row.operation !== intent.operation
  ) {
    return false;
  }
  if (!Number.isInteger(row.id) || row.id < 1 || row.id > 0x7fffffff) {
    return false;
  }
  return (
    row.document === intent.document &&
    row.text === (intent.document ? '' : '/start')
  );
}

function claim(store, key, fingerprint, nonce, inspectOnly) {
  return store.transaction(key, (state) => {
    if (state.status === undefined) {
      requireScope(!inspectOnly && Object.keys(state).length === 0);
      Object.assign(state, { fingerprint, nonce, status: 'uncertain' });
      return { submit: true, nonce };
    }
    requireScope(state.fingerprint === fingerprint && identifier(state.nonce));
    requireScope(['verified', 'uncertain'].includes(state.status));
    return { ...state, submit: false };
  });
}

function checkOwner(me, account) {
  requireScope(me?.className === 'User' && me.self === true && !me.bot);
  requireScope(
    typeof me.id === 'bigint' ||
      typeof me.id === 'string' ||
      Number.isSafeInteger(me.id)
  );
  requireScope(String(me.id) === account);
}

// The host keeps a dedicated authenticated user slot for the whole invocation.
// Its readback must correlate the random ID to a server message ID and fetch
// that exact message, including its author, destination and document.
export async function greeting(
  host,
  input,
  { confirm, signal, inspectOnly = false } = {}
) {
  const {
    client,
    style = 'gramjs',
    store,
    authorize,
    readback,
    now = Date.now,
  } = host;
  requireScope(confirm === true && ['gramjs', 'teleproto'].includes(style));
  requireScope(
    typeof readback === 'function' && typeof authorize === 'function'
  );
  const intent = scope(input);
  const key = digest(`greeting/${intent.account}/${intent.review}`);
  const fingerprint = digest(JSON.stringify(intent));
  const nonce = String(randomId());
  requireScope(identifier(nonce) && input.user?.id === intent.recipient);
  const send = request(intent, input.user, input.sticker, nonce);
  send.getBytes();
  const transport = client[style];
  async function permit(phase) {
    signal?.throwIfAborted();
    requireScope((await authorize(intent, phase)) === true);
    signal?.throwIfAborted();
  }
  await permit('inspect');
  const me = await transport.getMe({ signal });
  checkOwner(me, intent.account);
  const guard = async () => {
    await permit('submit');
    requireScope(now() < intent.expires);
  };
  if (!inspectOnly) {
    requireScope(client.pacing?.journal);
    await guard();
  }
  const saved = await claim(store, key, fingerprint, nonce, inspectOnly);
  if (saved.status === 'verified') {
    return { status: saved.status, id: saved.id };
  }
  if (saved.submit) {
    await beforeSend.run(
      () => beforeSend.run(() => {}, guard),
      () => transport.invoke(send, { signal })
    );
  }
  await permit('reconcile');
  const row = await readback(intent, saved.nonce, signal);
  signal?.throwIfAborted();
  if (!evidence(intent, saved.nonce, row)) {
    return { status: 'uncertain' };
  }
  const id = row.id;
  return store.transaction(key, (state) => {
    requireScope(
      state.fingerprint === fingerprint && state.nonce === saved.nonce
    );
    requireScope(
      state.status === 'uncertain' ||
        (state.status === 'verified' && state.id === id)
    );
    Object.assign(state, { status: 'verified', id });
    return { status: 'verified', id };
  });
}
