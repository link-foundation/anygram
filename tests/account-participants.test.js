import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { Anygram, createAdapter, Api } from '../src/index.js';
import { Api as Gram } from 'telegram/tl/index.js';
import { Api as Tele } from 'teleproto/tl/index.js';
import { TlCodec } from '../src/tl.js';

const channel = new Api.InputPeerChannel({ channelId: 73n, accessHash: 8n });
const first = 9007199254740993n;
const user = (id) => ({ _: 'user', id, access_hash: 11n, first_name: 'Alice' });
function page(...ids) {
  return {
    _: 'channels.channelParticipants',
    count: 19,
    chats: [],
    participants: ids.map((user_id) => ({ _: 'channelParticipant', user_id })),
    users: [user(4n), ...ids.map(user).reverse()],
  };
}
const styles = (call) =>
  new Anygram({ adapters: [createAdapter('mtproto', { call })] });
for (const style of ['gramjs', 'teleproto']) {
  it(`${style} joins only visible participants by exact ID across short and overlapping pages`, async () => {
    const codec = new TlCodec();
    const offsets = [];
    const client = styles((method, params) => {
      assert.equal(method, 'channels.getParticipants');
      offsets.push(params.offset);
      const bytes = codec.encode({ _: method, ...params });
      for (const vendor of [Gram, Tele]) {
        const request = new vendor.channels.GetParticipants({
          channel: new vendor.InputChannel({ channelId: 73n, accessHash: 8n }),
          filter: new vendor.ChannelParticipantsSearch({ q: 'ali' }),
          offset: params.offset,
          limit: 3,
          hash: 0n,
        });
        assert.deepEqual([...bytes], [...request.getBytes()]);
      }
      return { 0: page(first, 5n), 2: page(5n, 6n), 4: page() }[params.offset];
    })[style];
    const rows = await client.getParticipants(channel, {
      pageSize: 3,
      search: 'ali',
    });
    assert.deepEqual(offsets, [0, 2, 4]);
    assert.equal(rows.total, 19);
    assert.deepEqual(
      rows.map((row) => row.id),
      [first, 5n, 6n]
    );
    assert.equal(rows[0].participant.userId, first);
    assert.equal(rows[0].firstName, 'Alice');
    assert.equal((await client.getEntity(first)).id, first);
  });
  it(`${style} checks basic group identity, permission and search`, async () => {
    const participants = {
      _: 'chatParticipants',
      chat_id: 5n,
      participants: [{ _: 'chatParticipant', user_id: first }],
    };
    const client = styles((method, params) => {
      assert.equal(method, 'messages.getFullChat');
      assert.equal(params.chat_id, 5n);
      return {
        _: 'messages.chatFull',
        full_chat: { _: 'chatFull', id: 5n, participants },
        users: [user(first), user(6n)],
      };
    })[style];
    assert.equal(
      (await client.getParticipants(-5n, { search: 'ALi' }))[0].id,
      first
    );
    assert.equal(
      (await client.getParticipants(-5n, { search: 'Bob' })).length,
      0
    );
    participants.chat_id = 6n;
    await assert.rejects(client.getParticipants(-5n), /participant/i);
    participants._ = 'chatParticipantsForbidden';
    await assert.rejects(client.getParticipants(-5n), /hidden/i);
  });
  it(`${style} bounds participant reads and makes partial failures observable`, async () => {
    let calls = 0;
    let result = page(first, 7n);
    const client = styles(() => {
      calls++;
      return result;
    })[style];
    for (const options of [
      { limit: -1 },
      { offset: -1 },
      { pageSize: 201 },
      { maxPages: 0 },
    ]) {
      await assert.rejects(
        client.getParticipants(channel, options),
        RangeError
      );
    }
    assert.equal(calls, 0);
    const abort = new globalThis.AbortController();
    const stream = client.iterParticipants(channel, { signal: abort.signal });
    assert.equal((await stream.next()).value.id, first);
    abort.abort();
    await assert.rejects(stream.next(), { name: 'AbortError' });
    assert.equal(calls, 1);
    await assert.rejects(
      client.getParticipants(channel, { maxPages: 1 }),
      /limit/i
    );
    await assert.rejects(client.getParticipants(channel), /advance/i);
    result.users = [];
    await assert.rejects(client.getParticipants(channel), /participant/i);
    result = { _: 'channels.channelParticipantsNotModified' };
    await assert.rejects(client.getParticipants(channel), /participant/i);
  });
}
