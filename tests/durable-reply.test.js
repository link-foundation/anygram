import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { evidence } from '../src/receipts.js';

const message = { id: 8, out: true, message: 'ok' };
const peer = { _: 'inputPeerChannel', channel_id: 10n };
const other = { _: 'peerUser', user_id: 10n };

it('checks the original peer even when two MTProto messages have the same ID', () => {
  const send = (request, header, id = 8) =>
    evidence(
      'messages.sendMessage',
      {
        ...message,
        id,
        peer_id: { _: 'peerChannel', channel_id: 10n },
        reply_to: header,
      },
      { peer, message: 'ok', reply_to: request },
      'mtproto'
    );
  const target = { reply_to_msg_id: 7 };
  const external = { ...target, reply_to_peer_id: other };
  assert.ok(send(target, target));
  assert.equal(send(target, external), undefined);
  assert.equal(
    send(target, { ...target, replyToPeerId: { channelId: 11n } }),
    undefined
  );
  assert.equal(
    send(target, {
      ...target,
      reply_to_peer_id: { _: 'peerUser', channel_id: 10n },
    }),
    undefined
  );
  assert.equal(send(target, target, 7), undefined);
  const externalTarget = {
    replyToMsgId: 7,
    replyToPeerId: { _: 'inputPeerUser', userId: 10n },
  };
  assert.equal(send(externalTarget, target), undefined);
  assert.ok(send(externalTarget, external, 7));
});

it('checks both chat and message IDs in TDLib reply evidence', () => {
  const send = (chat, origin, id = 8) =>
    evidence(
      'sendMessage',
      {
        ...message,
        id,
        chat_id: 10,
        reply_to: { message_id: 7, chat_id: origin },
      },
      { chat_id: 10, reply_to: { message_id: 7, chat_id: chat } },
      'tdlib'
    );
  assert.ok(send(undefined, 10));
  assert.equal(send(undefined, 11), undefined);
  assert.equal(send(undefined, 10, 7), undefined);
  assert.equal(send(11, undefined), undefined);
  assert.ok(send(11, 11, 7));
});

it('requires a distinct local reply ID and explicit evidence for another Bot API chat', () => {
  const send = (chat, original, id = 8) =>
    evidence(
      'sendMessage',
      {
        from: { id: 1 },
        chat: { id: 10 },
        message_id: id,
        [chat === undefined ? 'reply_to_message' : 'external_reply']: {
          message_id: 7,
          chat: original,
        },
      },
      { chat_id: 10, reply_parameters: { message_id: 7, chat_id: chat } }
    );
  assert.ok(send(undefined, { id: 10 }));
  assert.equal(send(undefined, { id: 10 }, 7), undefined);
  assert.equal(send(11, undefined), undefined);
  assert.ok(send(11, { id: 11 }, 7));
});
