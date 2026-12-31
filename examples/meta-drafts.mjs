// Construct inside the scoped application context. The owner supplies a
// non-retrying transaction and a separate durable, single-use write claim.
import { Api } from '../src/index.js';
import { TlCodec } from '../src/tl.js';
import { identifier, positive } from '../src/telegram-id.js';
import { exact, inputPeer, requireMatch } from './meta-account.mjs';

const codec = new TlCodec();
const methods = {
  saveDraft: 'messages.SaveDraft',
  syncDrafts: 'messages.GetAllDrafts',
  clearAllDrafts: 'messages.ClearAllDrafts',
};
function chatId(peer) {
  const fields = ['userId', 'chatId', 'channelId'].filter(
    (key) => peer[key] !== undefined
  );
  requireMatch(fields.length === 1);
  const [key] = fields;
  const [kind, prefix] = {
    userId: ['PeerUser', ''],
    chatId: ['PeerChat', '-'],
    channelId: ['PeerChannel', '-100'],
  }[key];
  const id = exact(peer[key]);
  requireMatch(peer.className === kind && positive(id));
  const chat = prefix + id;
  requireMatch(
    identifier(chat) &&
      (kind !== 'PeerChat' || !chat.startsWith('-100') || chat.length === 4)
  );
  return chat;
}

function plainText(draft) {
  if (draft.className === 'DraftMessageEmpty') {
    requireMatch(draft.message === undefined);
    return '';
  }
  requireMatch(
    draft.className === 'DraftMessage' &&
      draft.date > 0 &&
      draft.message.length > 0 &&
      !/\p{Surrogate}/u.test(draft.message)
  );
  requireMatch(
    !draft.media &&
      !draft.richMessage &&
      !draft.replyTo &&
      !draft.suggestedPost &&
      !draft.effect &&
      !draft.entities?.length &&
      !draft.noWebpage &&
      !draft.invertMedia
  );
  return draft.message;
}

// Only a complete, unambiguous snapshot can justify removing a missing chat.
// A read link stores plain chat text. Do not flatten a topic or saved subdialog.
function snapshot(answer) {
  requireMatch(['Updates', 'UpdatesCombined'].includes(answer?.className));
  codec.encode(answer, 'Updates');
  const rows = new Map();
  for (const update of answer.updates) {
    requireMatch(
      update.className === 'UpdateDraftMessage' &&
        update.topMsgId === undefined &&
        update.savedPeerId === undefined
    );
    const chat = chatId(update.peer);
    requireMatch(!rows.has(chat));
    rows.set(chat, plainText(update.draft));
  }
  return rows;
}

function requestBody(method, input) {
  if (method !== 'saveDraft') {
    return Object.freeze({});
  }
  const { text, chat } = input;
  requireMatch(
    typeof text === 'string' &&
      text.length <= 20000 &&
      !/\p{Surrogate}/u.test(text)
  );
  return Object.freeze({ chat: exact(chat), text });
}

function guardedClient(host, method, body, permit, transport) {
  let used = false;
  return {
    async invoke(request) {
      requireMatch(!used && request.className === methods[method]);
      used = true;
      codec.encode(request);
      await permit();
      if (method === 'syncDrafts') {
        const answer = await transport.invoke(request);
        snapshot(answer);
        return answer;
      }
      if (method === 'saveDraft') {
        requireMatch(request.message === body.text);
        inputPeer(body.chat, request.peer);
      }
      requireMatch(
        (await host.claim({ userId: host.userId, method, body })) === true
      );
      await permit();
      requireMatch((await transport.invoke(request)) === true);
      await permit();
      const rows = snapshot(
        await transport.invoke(new Api.messages.GetAllDrafts())
      );
      if (method === 'saveDraft') {
        requireMatch((rows.get(body.chat) ?? '') === body.text);
      } else {
        requireMatch([...rows.values()].every((text) => text === ''));
      }
      return true;
    },
  };
}

export function metaDrafts(host) {
  const {
    userId,
    client,
    style = 'gramjs',
    createMessaging,
    createDrafts,
    chatStateWriters,
    now,
    queue,
  } = host;
  requireMatch(positive(userId) && ['gramjs', 'teleproto'].includes(style));
  const transport = client[style];
  const scoped = Object.freeze({ ...host, userId });
  async function run(method, input) {
    try {
      const body = requestBody(method, input);
      async function permit() {
        requireMatch(
          (await scoped.authorize({ userId, client, method, body })) === true
        );
      }
      await permit();
      return await scoped.transaction(async (store) => {
        const guard = guardedClient(scoped, method, body, permit, transport);
        const env = {
          store,
          now,
          queue,
          importer: () => ({ Api, helpers: { returnBigInt: BigInt } }),
          live: { draft: chatStateWriters({ store, now }).onDraft },
          connection: {
            async open() {
              await permit();
              return { client: guard };
            },
            async withPeer(selected, chat, use) {
              requireMatch(selected === guard && chat === body.chat);
              return use(inputPeer(chat, await scoped.resolvePeer(chat)));
            },
          },
        };
        requireMatch(typeof env.live.draft === 'function');
        const actions =
          method === 'saveDraft'
            ? createMessaging(env)
            : createDrafts(env, { userClient: () => guard });
        const result = await actions[method](body);
        requireMatch(result?.ok === true);
        await permit();
        return result;
      });
    } catch {
      return { ok: false, code: 'draft-unverified' };
    }
  }
  return Object.fromEntries(
    Object.keys(methods).map((method) => [
      method,
      (input) => run(method, input),
    ])
  );
}
