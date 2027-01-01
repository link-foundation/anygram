// Injected only into isolated copies of the reviewed commands. No login or transport.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { Anygram, Api, createAdapter } from '../src/index.js';
import { TlCodec } from '../src/tl.js';
import { isolatedJournal } from '../tests/fixtures/durability.js';

export function use(name) {
  if (name === 'lino-arguments') {
    return import('lino-arguments');
  }
  assert.equal(name, 'readline-sync');
  return { question: () => assert.fail('Unexpected prompt') };
}
const member = {
  _: 'user',
  id: 9007199254740993n,
  access_hash: 13n,
  username: 'alice',
  first_name: 'Alice',
};
const me = { _: 'user', id: 55n, self: true, first_name: 'Fixture' };
const bot = {
  _: 'user',
  id: 42n,
  access_hash: 14n,
  username: 'deepgptbot',
  bot: true,
};
const chat = {
  _: 'channel',
  id: 73n,
  access_hash: 12n,
  title: 'Fixture',
  username: 'fixture',
  megagroup: true,
};
const peer = { _: 'peerChannel', channel_id: 73n };
const users = [member, me, bot];
const messages = [0, 1, 14401].map((delta, i) => ({
  _: 'message',
  id: 5 - i,
  from_id: { _: 'peerUser', user_id: member.id },
  peer_id: peer,
  message: ['latest 👋', 'second', 'previous'][i],
  date: 1710000000 - delta,
}));
const codec = new TlCodec();
const calls = [];
function resolve(username) {
  if (username === chat.username) {
    return { peer, chats: [chat], users: [] };
  }
  const user = {
    alice: member,
    deepgptbot: bot,
    the_jacque_fresco: { ...member, id: 56n, username },
  }[username];
  assert.ok(user);
  return {
    peer: { _: 'peerUser', user_id: user.id },
    chats: [],
    users: [user],
  };
}
function participants({ channel, offset, limit }) {
  assert.equal(channel.channel_id, chat.id);
  const rows = users.slice(offset, offset + limit);
  return {
    _: 'channels.channelParticipants',
    count: 21,
    users: rows,
    chats: [],
    participants: rows.map(({ id }) => ({
      _: 'channelParticipant',
      user_id: id,
    })),
  };
}
const responses = {
  'contacts.resolveUsername': ({ username }) => resolve(username),
  'users.getUsers': ({ id }) => {
    assert.deepEqual(id, [{ _: 'inputUserSelf' }]);
    return [me];
  },
  'channels.getParticipants': participants,
  'messages.getDialogs': () => ({
    _: 'messages.dialogs',
    dialogs: [{ _: 'dialog', peer, top_message: 5 }],
    chats: [chat],
    users,
    messages,
  }),
  'messages.getHistory': ({ peer: input, offset_id }) => {
    assert.equal(input.channel_id, chat.id);
    return {
      _: 'messages.messages',
      users,
      chats: [chat],
      messages: messages.filter((row) => !offset_id || row.id < offset_id),
    };
  },
  'messages.getOldFeaturedStickers': () => ({ sets: [] }),
  'messages.getRecentStickers': () => ({ stickers: [] }),
  'messages.getMaskStickers': () => ({ sets: [{ id: 7n, access_hash: 33n }] }),
  'messages.getStickerSet': ({ stickerset }) => {
    assert.equal(stickerset.id, 7n);
    return {
      documents: [
        {
          id: '9007199254740995',
          access_hash: '11',
          file_reference: Buffer.from([1, 2]),
          attributes: [{ _: 'documentAttributeSticker', alt: '👋' }],
        },
      ],
    };
  },
  'messages.getFavedStickers': () => ({ stickers: [] }),
  'messages.sendMedia': ({ media, peer: recipient, message }) => {
    assert.equal(String(media.id.id), '9007199254740995');
    assert.deepEqual([...media.id.file_reference], [1, 2]);
    assert.equal(message, '');
    assert.ok([member.id, 56n].includes(recipient.user_id));
    return { _: 'updatesTooLong' };
  },
  'messages.sendMessage': ({ message, peer: recipient }) => {
    assert.equal(message, '/start');
    assert.equal(recipient.user_id, bot.id);
    return { _: 'updatesTooLong' };
  },
};

// Stateless read fixtures shared with Meta Sovereign's original user scanner.
export function scanReply(method, params) {
  assert.ok(
    [
      'channels.getParticipants',
      'contacts.resolveUsername',
      'messages.getDialogs',
      'messages.getHistory',
    ].includes(method),
    method
  );
  return responses[method](params);
}

export function call(method, params) {
  assert.ok(calls.length < 30 && Object.hasOwn(responses, method), method);
  codec.encode({ _: method, ...params });
  const result = responses[method](params);
  calls.push([method, String(params.peer?.user_id ?? params.offset ?? '')]);
  return result;
}

export async function usingTelegram(run) {
  const fixture = new Anygram({
    durability: isolatedJournal(),
    adapters: [createAdapter('mtproto', { call })],
  });
  const timer = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...args) =>
    ms === 30000 ? timer(fn, 0, ...args) : timer(fn, ms, ...args);
  try {
    await run({ client: fixture[process.env.FIXTURE_STYLE], Api });
    await writeFile('calls.json', JSON.stringify(calls), { flag: 'wx' });
  } finally {
    globalThis.setTimeout = timer;
  }
}
