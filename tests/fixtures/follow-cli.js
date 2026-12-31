import assert from 'node:assert/strict';
import { isolatedJournal } from './durability.js';
import { Anygram, createAdapter } from '../../src/index.js';

const channel = (id, username) => ({
  _: 'channel',
  id,
  access_hash: -id,
  title: username,
  username,
  date: 1,
  photo: { _: 'chatPhotoEmpty' },
  megagroup: true,
});
const updates = () => ({
  _: 'updates',
  updates: [],
  chats: [],
  users: [],
  date: 1,
  seq: 1,
});
function page() {
  return {
    _: 'messages.dialogs',
    dialogs: [
      {
        _: 'dialog',
        peer: { _: 'peerChannel', channel_id: 7n },
        top_message: 0,
        read_inbox_max_id: 0,
        read_outbox_max_id: 0,
        unread_count: 0,
        unread_mentions_count: 0,
        unread_reactions_count: 0,
        unread_poll_votes_count: 0,
        notify_settings: { _: 'peerNotifySettings' },
      },
    ],
    chats: [channel(7n, 'existing')],
    users: [],
    messages: [],
  };
}
function response(request) {
  switch (request._) {
    case 'messages.getDialogs':
      return page();
    case 'contacts.resolveUsername':
      return {
        _: 'contacts.resolvedPeer',
        peer: { _: 'peerChannel', channel_id: 8n },
        chats: [channel(8n, request.username)],
        users: [],
      };
    case 'channels.joinChannel':
      return {
        _: 'messages.chatInviteJoinResultOk',
        updates: {
          ...updates(),
          chats: [channel(request.channel.channel_id, 'fresh')],
        },
      };
    case 'messages.getHistory':
      return {
        _: 'messages.messages',
        messages: [
          {
            _: 'message',
            id: 3,
            peer_id: { _: 'peerChannel', channel_id: 8n },
            date: 1,
            message: 'Recent history',
          },
        ],
        topics: [],
        chats: [],
        users: [],
      };
    case 'channels.leaveChannel':
      return {
        ...updates(),
        chats: [
          { ...channel(request.channel.channel_id, 'fresh'), left: true },
        ],
      };
    default:
      assert.fail(`Unexpected CLI request ${request._}`);
  }
}
function harness(handle = response) {
  const calls = [],
    closed = [],
    output = [];
  let configured = 0;
  const client = new Anygram({
    durability: isolatedJournal(),
    adapters: [
      createAdapter('mtproto', {
        connect: async () => {},
        call: async (method, params) => {
          const request = { _: method, ...params };
          calls.push(request);
          return handle(request);
        },
        disconnect: async () => closed.push('disconnect'),
        destroy: async () => closed.push('destroy'),
      }),
    ],
  });
  return {
    client,
    calls,
    closed,
    output,
    io: {
      write: (value) => output.push(value),
      createAccount: async () => {
        configured++;
        return {
          run: (task) => client.withConnection(task, { cleanupDelay: 0 }),
        };
      },
    },
    configured: () => configured,
  };
}

export { channel, updates, page, response, harness };
