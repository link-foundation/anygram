import {
  Anygram,
  type AccountCollection,
  type AccountMessage,
} from '../src/index.js';

export async function collections(client: Anygram) {
  const messages = await client.gramjs.getMessages('channel', { limit: 1 });
  const typed: AccountCollection<AccountMessage | undefined> = messages;
  const total: number = messages.total;
  const first = typed[0]?.text;
  const dialogs = await client.teleproto.getDialogs({ limit: 0 });
  const dialogTotal: number = dialogs.total;
  // @ts-expect-error A count is a number, even for an empty collection.
  const invalid: string = dialogs.total;
  return { total, first, dialogTotal, invalid };
}

export async function* dialogDrafts(client: Anygram) {
  for await (const dialog of client.teleproto.iterDialogs()) {
    if (dialog.draft) {
      const { text, rawText, replyToMsgId, date } = dialog.draft;
      yield { chat: dialog.id, text, rawText, replyToMsgId, date };
    }
  }
}

export async function saveTopicDraft(
  client: Anygram,
  peer: unknown,
  message: string,
  topMsgId: number,
  signal: AbortSignal
): Promise<boolean> {
  if (!message.trim()) throw new TypeError('Expected nonempty draft text');
  return client.teleproto.saveDraft(peer, {
    message,
    topMsgId,
    parseMode: false,
    linkPreview: false,
    signal,
  });
}
