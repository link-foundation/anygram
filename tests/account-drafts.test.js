import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { Api as Older } from 'telegram/tl/index.js';
import { Api as Current } from 'teleproto/tl/index.js';
import { MarkdownParser } from 'teleproto/extensions/markdown.js';
import * as methods from 'teleproto/client/methods/messages.js';
import { Anygram, createAdapter } from '../src/index.js';
import { TlCodec } from '../src/tl.js';

const peer = new Current.InputPeerChat({ chatId: 73n });
const codec = new TlCodec();
const routed = (call) =>
  new Anygram({
    adapters: [
      createAdapter('mtproto', { call }),
      createAdapter('unused', { call: assert.fail }, { kind: 'mtproto' }),
    ],
  });

async function original(method, params) {
  const vendor = {
    parseMode: MarkdownParser,
    getInputEntity: async (input) => input,
    invoke: (request) => request.getBytes(),
    api: {
      messages: {
        clearAllDrafts: (args) =>
          new Current.messages.ClearAllDrafts(args).getBytes(),
      },
    },
  };
  return methods[method](vendor, peer, params);
}

for (const style of ['gramjs', 'teleproto']) {
  it(`${style} preserves teleproto draft request bytes, including omitted and false options`, async () => {
    const sent = [];
    const client = routed((name, params) => {
      sent.push(codec.encode({ _: name, ...params }));
      return true;
    })[style];
    for (const options of [
      {},
      {
        message: '**😀** post',
        linkPreview: false,
        replyTo: 3,
        topMsgId: 2,
        quoteText: '😀',
        quoteOffset: 0,
        quoteEntities: [
          new Current.MessageEntityBold({ offset: 0, length: 2 }),
        ],
        replyToPeerId: new Current.InputPeerSelf(),
      },
      {
        message: '**literal**',
        parseMode: false,
        linkPreview: true,
        topMsgId: 8,
      },
      {
        message: 'item',
        formattingEntities: [],
        replyTo: new Current.InputReplyToMessage({
          replyToMsgId: 6,
          todoItemId: 3,
        }),
        media: new Current.InputMediaEmpty(),
        invertMedia: true,
        effect: 9007199254740993n,
      },
      { message: '**yes**', parseMode: null, formattingEntities: null },
      {
        message: 'offer',
        suggestedPost: new Current.SuggestedPost({ scheduleDate: 456 }),
        richMessage: new Current.InputRichMessage({ blocks: [] }),
      },
    ]) {
      const expected = await original('saveDraft', options);
      assert.equal(await client.saveDraft(peer, Object.freeze(options)), true);
      assert.deepEqual(Array.from(sent.shift()), Array.from(expected));
    }
    assert.equal(await client.clearDraft(peer), true);
    assert.deepEqual(
      Array.from(sent.shift()),
      Array.from(await original('clearDraft'))
    );
    assert.equal(await client.clearAllDrafts(), true);
    assert.deepEqual(
      Array.from(sent.shift()),
      Array.from(await original('clearAllDrafts'))
    );
    assert.equal(sent.length, 0);
  });
  it(`${style} validates draft contents and exact targets before writing`, async () => {
    const calls = [];
    const client = routed((method, params) => {
      calls.push([method, params]);
      return false;
    })[style];
    for (const options of [
      null,
      'text',
      { text: 'typo' },
      { message: null },
      { message: false },
      { replyTo: 0 },
      { replyTo: 2147483648 },
      { topMsgId: -1 },
      { quoteText: 'orphan' },
      { replyTo: 1, quoteOffset: 5 },
      {
        message: 'x',
        formattingEntities: [{ _: 'messageEntityBold', offset: 0, length: 2 }],
      },
      { linkPreview: null },
      { effect: 2 ** 53 },
      { replyTo: 1, quoteText: 'x', quoteOffset: -1 },
      { replyTo: new Current.InputReplyToMessage({ replyToMsgId: 0 }) },
    ]) {
      await assert.rejects(client.saveDraft(peer, options));
    }
    await assert.rejects(client.clearDraft(2 ** 53));
    await assert.rejects(
      client.clearDraft({ _: 'inputPeerChat', chat_id: 2 ** 53 })
    );
    await assert.rejects(
      client.clearDraft(peer, { media: { _: 'inputMediaEmpty' } })
    );
    await assert.rejects(client.clearAllDrafts({ peer }));
    const signal = globalThis.AbortSignal.abort();
    await assert.rejects(client.clearAllDrafts({ signal }), {
      name: 'AbortError',
    });
    await assert.rejects(client.saveDraft(peer, { signal }), {
      name: 'AbortError',
    });
    assert.equal(calls.length, 0);
    assert.equal(
      await client.saveDraft(peer, {
        message: '<i>x</i>',
        parseMode: 'html',
        replyTo: { id: 7 },
        topMsgId: { id: 4 },
      }),
      false
    );
    assert.equal(calls[0][1].message, 'x');
    assert.equal(calls[0][1].entities[0]._, 'messageEntityItalic');
    assert.equal(calls[0][1].reply_to.reply_to_msg_id, 7);
    assert.equal(calls[0][1].reply_to.top_msg_id, 4);
    assert.equal(await client.clearAllDrafts(), false);
    assert.equal(calls.length, 2);
  });
  it(`${style} rejects an ambiguous draft response without replay`, async () => {
    let attempts = 0;
    const client = routed(() => {
      attempts++;
      return { ok: true };
    })[style];
    await assert.rejects(client.clearDraft(peer), /Bool/);
    assert.equal(attempts, 1);
  });
}
it('GramJS accepts supported drafts and refuses silent field loss for newer layers', async () => {
  const sent = [];
  const client = new Anygram({
    adapters: [
      createAdapter(
        'gramjs',
        {
          invoke(request) {
            sent.push(request.getBytes());
            return true;
          },
        },
        { Api: Older }
      ),
    ],
  }).teleproto;
  await client.saveDraft(peer, { message: 'plain', linkPreview: false });
  assert.deepEqual(
    sent[0],
    new Older.messages.SaveDraft({
      peer: new Older.InputPeerChat({ chatId: 73n }),
      message: 'plain',
      entities: [],
      noWebpage: true,
    }).getBytes()
  );
  await assert.rejects(
    client.saveDraft(peer, { suggestedPost: { _: 'suggestedPost' } }),
    /suggestedPost/
  );
  await assert.rejects(
    client.saveDraft(peer, {
      replyTo: {
        _: 'inputReplyToMessage',
        reply_to_msg_id: 3,
        todo_item_id: 5,
      },
    }),
    /todoItemId/
  );
  assert.equal(sent.length, 1);
});
