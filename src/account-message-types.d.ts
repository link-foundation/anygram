import type {
  GramStyleObject,
  GramStyleClient,
  Parameters,
  RequestOptions,
  FormattedText,
  TlRequest,
} from './index.js';
import type { LegacyInteger, LongValue } from './api-classes.js';

export type AccountReactionInput =
  | string
  | bigint
  | number
  | LegacyInteger
  | { className: string }
  | { _: 'reactionEmoji'; emoticon: string }
  | { _: 'reactionCustomEmoji'; document_id: LongValue }
  | { _: 'reactionEmpty' | 'reactionPaid' };
interface ReactionListData<Entity> {
  count: number;
  reactions: Entity[];
  chats: Entity[];
  users: Entity[];
}
export interface AccountReactionList
  extends GramStyleObject, ReactionListData<GramStyleObject> {
  nextOffset?: string;
}
export interface AccountReactionCanonicalList
  extends TlRequest, ReactionListData<TlRequest> {
  next_offset?: string;
}
export interface AccountReactionListOptions extends RequestOptions {
  reaction?: AccountReactionInput;
  limit?: number;
  offset?: string;
}
export interface AccountReactionMethods<Updates, List> {
  sendReaction(
    peer: unknown,
    id: number,
    reaction?: readonly AccountReactionInput[] | null,
    big?: boolean,
    addToRecent?: boolean,
    options?: RequestOptions
  ): Promise<Updates>;
  getReactionUsers(
    peer: unknown,
    id: number,
    options?: AccountReactionListOptions
  ): Promise<List>;
}

export interface AccountRichContent extends GramStyleObject {
  part?: boolean;
  rtl?: boolean;
  blocks: GramStyleObject[];
  photos: GramStyleObject[];
  documents: GramStyleObject[];
}
export interface AccountRichCanonicalMessage extends TlRequest {
  id: number;
  rich_message?: TlRequest & {
    part?: boolean;
    blocks: TlRequest[];
    photos: TlRequest[];
    documents: TlRequest[];
  };
}
export interface AccountRichMethods<Message> {
  getRichMessage(
    peer: unknown,
    message: number | { id: number },
    options?: RequestOptions
  ): Promise<Message | undefined>;
}

export interface AccountTextEntity extends GramStyleObject {
  offset: number;
  length: number;
}
export type AccountTextEntityInput = { offset: number; length: number } & (
  | { className: string }
  | { _: string; [key: string]: unknown }
);
/** Synchronous parser callbacks use Telegram UTF-16 code-unit offsets. */
export interface AccountParseMode {
  parse(text: string): [string, AccountTextEntityInput[]];
  /** SDK callbacks can declare their own nominal entity classes. */
  unparse(text: string, entities: any[]): string;
}
export type AccountParseModeInput =
  | AccountParseMode
  | 'html'
  | 'md'
  | 'markdown'
  | 'md2'
  | 'markdownv2'
  | false
  | null
  | undefined;
export interface AccountUploadProgress {
  (fraction: number): unknown;
  isCanceled?: boolean;
}
export interface AccountUploadOptions extends Parameters, RequestOptions {
  filename?: string;
  partSize?: number;
  maxParts?: number;
  maxBytes?: number;
  /** One to sixteen simultaneous parts; one by default. */
  workers?: number;
  onProgress?: (uploaded: number, total: number) => unknown;
  /** SDK fractional progress, including the initial zero. */
  progressCallback?: AccountUploadProgress;
}
export interface AccountMediaOptions extends AccountUploadOptions {
  /** JPEG/PNG sources are photos by default; other sources are documents. */
  forceDocument?: boolean;
  asImage?: boolean;
  mimeType?: string;
  attributes?: readonly AccountShareInput[];
  thumb?: unknown;
  voiceNote?: boolean;
  videoNote?: boolean;
  supportsStreaming?: boolean;
  spoiler?: boolean;
  ttlSeconds?: number;
  nosoundVideo?: boolean;
  forceFile?: boolean;
  videoCover?: AccountShareInput;
  videoTimestamp?: number;
  stickers?: readonly AccountShareInput[];
  livePhoto?: boolean;
  video?: AccountShareInput;
}
type DraftObject =
  | { className: string }
  | { _: string; [key: string]: unknown };
export type DraftControls = Pick<
  RequestOptions,
  'signal' | 'timeout' | 'dc' | 'migrate'
>;
export interface AccountDraftOptions extends DraftControls {
  message?: string;
  parseMode?: AccountParseModeInput;
  formattingEntities?: readonly AccountTextEntityInput[] | null;
  linkPreview?: boolean;
  replyTo?: number | { id: number } | DraftObject;
  topMsgId?: number | { id: number };
  replyToPeerId?: unknown;
  quoteText?: string;
  quoteEntities?: readonly AccountTextEntityInput[];
  quoteOffset?: number;
  invertMedia?: boolean;
  media?: DraftObject;
  effect?: LongValue;
  suggestedPost?: DraftObject;
  richMessage?: DraftObject;
}
export interface AccountMessageOptions extends AccountMediaOptions {
  message?: string | FormattedText;
  file?: unknown;
  replyTo?: number;
  silent?: boolean;
  linkPreview?: boolean;
  randomId?: bigint;
  formattingEntities?: readonly AccountTextEntityInput[];
  entities?: readonly AccountTextEntityInput[];
  parseMode?: AccountParseModeInput;
}
export interface AccountMessageEditOptions extends AccountMediaOptions {
  text?: string | FormattedText;
  file?: unknown;
  linkPreview?: boolean;
  formattingEntities?: readonly AccountTextEntityInput[];
  entities?: readonly AccountTextEntityInput[];
  parseMode?: AccountParseModeInput;
}
export type AccountCaption = string | FormattedText;
/** Scalar captions belong to the first album item; arrays follow item order. */
export interface AccountAlbumOptions extends AccountMessageOptions {
  caption?: AccountCaption | readonly AccountCaption[];
}
export interface AccountFileOptions extends AccountAlbumOptions {
  file: unknown;
}
/** Per-item formatting overrides album settings; FormattedText owns its entities. */
export interface AccountAlbumEntry extends AccountMessageOptions {
  file: unknown;
  caption?: AccountCaption;
}
export interface AccountMediaMethods {
  sendFile(peer: unknown, options: AccountFileOptions): Promise<unknown>;
  sendAlbum(
    peer: unknown,
    files: readonly unknown[],
    options?: AccountAlbumOptions
  ): Promise<unknown>;
}
export interface AccountMessagePinOptions extends RequestOptions {
  notify?: boolean;
  pmOneSide?: boolean;
}
export interface AccountMessageDeleteOptions extends RequestOptions {
  /** GramJS defaults to false; teleproto defaults to true. */
  revoke?: boolean;
}
export type AccountShareInput =
  | { className: string }
  | { _: string; [key: string]: unknown };
export interface AccountButtonClickOptions extends RequestOptions {
  sharePhone?: boolean | string | AccountShareInput;
  shareGeo?: readonly [longitude: number, latitude: number] | AccountShareInput;
  password?: string;
}
export interface AccountPollText extends GramStyleObject {
  text: string;
  entities: AccountTextEntity[];
}
export interface AccountPollAnswer extends GramStyleObject {
  text: AccountPollText;
  option: Uint8Array;
}
export interface AccountPoll extends GramStyleObject {
  id: bigint;
  hash?: bigint;
  question: AccountPollText;
  answers: AccountPollAnswer[];
  closed?: boolean;
  multipleChoice?: boolean;
}
export interface AccountMessagePoll extends GramStyleObject {
  poll: AccountPoll;
  results: GramStyleObject;
}
export interface AccountMessageClickOptions extends AccountButtonClickOptions {
  i?: number | readonly number[];
  j?: number;
  text?: string | ((text: string | AccountPollText) => boolean);
  filter?: (value: AccountMessageButton | AccountPollAnswer) => boolean;
  data?: Uint8Array;
}
export type AccountButtonResult =
  | AccountMessage
  | GramStyleObject
  | string
  | null
  | undefined;
export interface AccountMessageButton {
  readonly button: GramStyleObject;
  readonly client: GramStyleClient;
  readonly text: string;
  readonly data?: Uint8Array;
  readonly inlineQuery?: string;
  readonly url?: string;
  click(options?: AccountButtonClickOptions): Promise<AccountButtonResult>;
}
export interface AccountMessageFile {
  readonly media: GramStyleObject;
  /** Both pinned SDKs leave compact file IDs unsupported. */
  readonly id: never;
  readonly name?: string;
  readonly mimeType?: string;
  readonly width?: number;
  readonly height?: number;
  readonly duration?: number;
  readonly title?: string;
  readonly performer?: string;
  readonly emoji?: string;
  readonly stickerSet?: GramStyleObject;
  readonly size?: number | bigint;
}
interface AccountPeerView {
  readonly client: GramStyleClient;
  readonly chatId?: bigint;
  readonly senderId?: bigint;
  readonly chat?: GramStyleObject;
  readonly sender?: GramStyleObject;
  readonly inputChat?: GramStyleObject;
  readonly inputSender?: GramStyleObject;
  readonly isPrivate?: boolean;
  readonly isChannel: boolean;
  readonly isGroup?: boolean;
  getInputChat(options?: RequestOptions): Promise<GramStyleObject | undefined>;
  getChat(options?: RequestOptions): Promise<GramStyleObject | undefined>;
  getInputSender(
    options?: RequestOptions
  ): Promise<GramStyleObject | undefined>;
  getSender(options?: RequestOptions): Promise<GramStyleObject | undefined>;
}
export interface AccountForward extends AccountPeerView {
  readonly originalFwd: GramStyleObject & {
    fromId?: GramStyleObject;
    fromName?: string;
    date: number;
  };
}
/** A detached account response with methods bound to its owning style and route. */
export interface AccountMessage extends GramStyleObject, AccountPeerView {
  _: 'message' | 'messageService';
  id: number;
  date: number;
  message?: string;
  peerId: GramStyleObject;
  fromId?: GramStyleObject;
  out?: boolean;
  post?: boolean;
  replyTo?: GramStyleObject & { replyToMsgId?: number };
  entities?: AccountTextEntity[];
  readonly isReply: boolean;
  readonly replyToMsgId?: number;
  fwdFrom?: AccountForward['originalFwd'];
  viaBotId?: bigint;
  readonly forward?: AccountForward;
  readonly viaBot?: GramStyleObject;
  readonly viaInputBot?: GramStyleObject;
  readonly actionEntities?: (GramStyleObject | undefined)[];
  readonly toId?: GramStyleObject;
  rawText: string;
  text: string;
  richMessage?: AccountRichContent;
  readonly richText?: string;
  readonly richMarkdown?: string;
  readonly richHtml?: string;
  fetchRichMessage(options?: RequestOptions): Promise<this>;
  readonly photo?: GramStyleObject;
  readonly document?: GramStyleObject;
  readonly webPreview?: GramStyleObject;
  readonly audio?: GramStyleObject;
  readonly voice?: GramStyleObject;
  readonly video?: GramStyleObject;
  readonly videoNote?: GramStyleObject;
  readonly gif?: GramStyleObject;
  readonly sticker?: GramStyleObject;
  readonly contact?: GramStyleObject;
  readonly game?: GramStyleObject;
  readonly geo?: GramStyleObject;
  readonly invoice?: GramStyleObject;
  readonly poll?: AccountMessagePoll;
  readonly venue?: GramStyleObject;
  readonly dice?: GramStyleObject;
  readonly file?: AccountMessageFile;
  readonly buttonCount: number;
  readonly buttons?: AccountMessageButton[][];
  getButtons(
    options?: RequestOptions
  ): Promise<AccountMessageButton[][] | undefined>;
  click(options?: AccountMessageClickOptions): Promise<AccountButtonResult>;
  getReplyMessage(
    options?: RequestOptions
  ): Promise<AccountMessage | undefined>;
  respond(options?: AccountMessageOptions): Promise<AccountMessage | undefined>;
  reply(options?: AccountMessageOptions): Promise<AccountMessage | undefined>;
  edit(
    options?: AccountMessageEditOptions
  ): Promise<AccountMessage | undefined>;
  delete(options?: AccountMessageDeleteOptions): Promise<GramStyleObject[]>;
  forwardTo(
    peer: unknown,
    options?: Parameters & RequestOptions
  ): Promise<AccountMessage[]>;
  copy(
    peer: unknown,
    options?: Parameters & RequestOptions
  ): Promise<AccountMessage | undefined>;
  react(
    reaction?: AccountReactionInput | readonly AccountReactionInput[] | null,
    big?: boolean,
    addToRecent?: boolean,
    options?: RequestOptions
  ): Promise<GramStyleObject>;
  getReactions(
    limit?: number,
    reaction?: AccountReactionInput,
    offset?: string,
    options?: RequestOptions
  ): Promise<AccountReactionList>;
  downloadMedia(options?: Parameters & RequestOptions): Promise<Uint8Array>;
  pin(options?: AccountMessagePinOptions): Promise<AccountMessage | undefined>;
  unpin(options?: AccountMessagePinOptions): Promise<void>;
  markAsRead(options?: RequestOptions): Promise<boolean>;
  getEntitiesText(Class?: {
    className: string;
  }): [AccountTextEntity, string][] | undefined;
}
