// Supply Meta Sovereign's two action factories from the application. Keep a
// separate instance, connection, store and authorization policy for each user.
import { Api } from '../src/index.js';
import { accountMessageId } from '../src/account-message-id.js';
import { identifier, positive } from '../src/telegram-id.js';

export function requireMatch(ok) {
  if (!ok) {
    throw new TypeError('Unverified Meta Sovereign request or response');
  }
}
export function exact(value) {
  requireMatch(
    typeof value === 'string' ||
      typeof value === 'bigint' ||
      Number.isSafeInteger(value)
  );
  const id = String(value);
  requireMatch(identifier(id));
  return id;
}

// Telegram usernames change owners. Bypass any entity cache and match the
// resolved peer, type and current username in the same server answer.
export async function resolveUsername(transport, name) {
  const username = name.slice(1).toLowerCase();
  const { peer, users, chats } = await transport.invoke(
    new Api.contacts.ResolveUsername({ username })
  );
  const user = peer.className === 'PeerUser';
  requireMatch(user || peer.className === 'PeerChannel');
  const id = exact(user ? peer.userId : peer.channelId);
  const matches = (user ? users : chats).filter((e) => exact(e.id) === id);
  requireMatch(positive(id) && matches.length === 1);
  const [entity] = matches;
  requireMatch(
    entity.className === (user ? 'User' : 'Channel') &&
      entity.username?.toLowerCase() === username
  );
  return entity;
}

export function inputPeer(chat, peer) {
  if (chat.startsWith('-100') && chat.length > 4) {
    requireMatch(
      peer.className === 'InputPeerChannel' &&
        exact(peer.channelId) === chat.slice(4)
    );
    return new Api.InputPeerChannel({
      channelId: BigInt(peer.channelId),
      accessHash: peer.accessHash,
    });
  }
  if (chat.startsWith('-')) {
    requireMatch(
      peer.className === 'InputPeerChat' && exact(peer.chatId) === chat.slice(1)
    );
    return new Api.InputPeerChat({ chatId: BigInt(peer.chatId) });
  }
  requireMatch(
    peer.className === 'InputPeerUser' && exact(peer.userId) === chat
  );
  return new Api.InputPeerUser({
    userId: BigInt(peer.userId),
    accessHash: peer.accessHash,
  });
}

const operations = {
  contactStatuses: 'contacts.GetStatuses',
  messageReadTime: 'messages.GetOutboxReadDate',
  transcribeAudio: 'messages.TranscribeAudio',
  rateTranscription: 'messages.RateTranscribedAudio',
};

function validateResult(method, answer) {
  if (method === 'rateTranscription') {
    requireMatch(answer === true);
  }
  if (method === 'messageReadTime') {
    requireMatch(
      Number.isInteger(answer?.date) &&
        answer.date > 0 &&
        answer.date <= 0x7fffffff
    );
  }
  if (method === 'contactStatuses') {
    requireMatch(Array.isArray(answer));
    for (const row of answer) {
      requireMatch(
        positive(exact(row.userId)) &&
          row.status?.className?.startsWith('UserStatus')
      );
    }
  }
  if (method === 'transcribeAudio') {
    requireMatch(positive(exact(answer?.transcriptionId)));
    requireMatch(typeof answer.text === 'string');
    requireMatch(
      answer.pending === undefined || typeof answer.pending === 'boolean'
    );
  }
  return answer;
}

function requestBody(method, input) {
  if (method === 'contactStatuses') {
    return {};
  }
  const { id, chat, transcriptionId, good } = input;
  requireMatch(Number.isInteger(id));
  const body = { chat: exact(chat), id: accountMessageId(id) };
  if (method === 'messageReadTime') {
    requireMatch(positive(body.chat));
  }
  if (method === 'rateTranscription') {
    requireMatch(positive(exact(transcriptionId)) && typeof good === 'boolean');
    Object.assign(body, { transcriptionId: String(transcriptionId), good });
  }
  return body;
}

async function transcript(store, transcriptLinkId, method, body) {
  if (!['transcribeAudio', 'rateTranscription'].includes(method)) {
    return;
  }
  const key = transcriptLinkId(body.chat, body.id);
  const row = await store.get(key);
  if (!row && method === 'transcribeAudio') {
    return;
  }
  requireMatch(
    row?.id === key &&
      row.source === 'telegram' &&
      row.kind === 'transcript' &&
      row.chat === body.chat &&
      row.msgId === body.id
  );
  if (row.pending === true && method === 'transcribeAudio') {
    return;
  }
  const { transcriptionId, text, pending, trialRemains, trialUntil } = row;
  requireMatch(
    positive(transcriptionId) && pending === false && typeof text === 'string'
  );
  if (method === 'rateTranscription') {
    requireMatch(transcriptionId === body.transcriptionId);
    return;
  }
  return {
    ok: true,
    transcriptionId,
    text,
    pending,
    ...(trialRemains === undefined ? {} : { trialRemains, trialUntil }),
  };
}

export function metaAccount({
  client,
  style = 'gramjs',
  userId,
  authorize,
  resolvePeer,
  queue,
  store,
  now,
  createContactsActions,
  createTranscribe,
  transcriptLinkId,
}) {
  requireMatch(['gramjs', 'teleproto'].includes(style) && positive(userId));
  const transport = client[style];
  async function run(method, input) {
    const body = Object.freeze(requestBody(method, input));
    const permit = async () =>
      (await authorize({ method, body, userId, client })) === true;
    if (!(await permit())) {
      return { ok: false, supported: false };
    }
    const saved = await transcript(store, transcriptLinkId, method, body);
    if (saved) {
      return (await permit()) ? saved : { ok: false, supported: false };
    }
    const connection = {
      async withPeer(selected, chat, use) {
        requireMatch(selected === guard && chat === body.chat);
        return use(inputPeer(chat, await resolvePeer(chat)));
      },
    };
    const guard = {
      async invoke(request) {
        requireMatch(
          request.className === operations[method] && (await permit())
        );
        return validateResult(method, await transport.invoke(request));
      },
    };
    const env = {
      queue,
      store,
      connection,
      importer: () => ({ Api, helpers: { returnBigInt: BigInt } }),
    };
    const context = { userClient: () => guard, now };
    // Only the authorized account store survives an individual request.
    const actions =
      method === 'contactStatuses' || method === 'messageReadTime'
        ? createContactsActions(env, context)
        : createTranscribe(env, context);
    const answer = await actions[method](body);
    if (method !== 'rateTranscription' && !(await permit())) {
      return { ok: false, supported: false };
    }
    if (method === 'messageReadTime' && answer.read && answer.date === null) {
      return { ...answer, read: null };
    }
    return answer;
  }
  return Object.fromEntries(
    Object.keys(operations).map((method) => [
      method,
      (body) => run(method, body),
    ])
  );
}
