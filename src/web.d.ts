import type { Anygram } from './index.js';
import type { Admission, JournalStore } from './durability.js';
export type WebRequest = Readonly<
  {
    key: string;
    account: string;
    client: 'a' | 'k';
    peer: string;
    topic?: string;
  } & (
    | { operation: 'draft'; topic?: never; text: string; write: true }
    | { operation: 'dialogs'; topic?: never }
    | { operation: 'archive' | 'unarchive'; topic?: never; write: true }
    | { operation: 'search'; text: string }
    | { operation: 'thread'; topic: string; message: string }
    | { operation: 'inspect' | 'schedule'; message: string }
    | { operation: 'pin' | 'unpin'; message: string; write: true }
    | { operation: 'send'; text: string; write: true }
    | {
        operation: 'edit' | 'reply' | 'reaction' | 'unreact';
        message: string;
        text: string;
        write: true;
      }
  )
>;
export type WebResult =
  | {
      key: string;
      state: 'verified';
      message: string;
      topic?: string;
      scheduledAt?: number;
      replyTo?: string;
      pinned?: boolean;
      reaction?: string;
      chosen?: boolean;
    }
  | { key: string; state: 'verified'; peer: string; draftDate: number }
  | { key: string; state: 'verified'; peer: string; archived: boolean }
  | { key: string; state: 'uncertain' };
type Invoke = (request: WebRequest, signal?: AbortSignal) => Promise<WebResult>;
type Session = { account: string; profile: string; build: string };
export interface WebOptions<T> extends Session {
  client: 'a' | 'k';
  enabled: boolean;
  role: 'user';
  operations: WebRequest['operation'][];
  /** Optional diagnostics. No page data, request keys or identities. */
  trace?: (
    stage:
      | 'text-denied'
      | 'operation-denied'
      | 'intent-saved'
      | 'evidence-mismatch'
  ) => void;
  store?: JournalStore;
  pacing: Pick<Admission, 'run'>;
  page?: {
    on(event: 'crash' | 'close', listener: () => void): unknown;
    off(event: 'crash' | 'close', listener: () => void): unknown;
    isClosed(): boolean;
    context?(): {
      browser(): {
        on(event: 'disconnected', listener: () => void): unknown;
        off(event: 'disconnected', listener: () => void): unknown;
        isConnected(): boolean;
      } | null;
    };
  };
  commander: {
    pageTrigger(config: {
      name: string;
      condition: (where: { url: string }) => boolean;
      action: (ctx: T & { abortSignal: AbortSignal }) => Promise<void>;
    }): () => void;
  };
  driver: {
    inspect(
      ctx: T,
      signal: AbortSignal,
      request: WebRequest
    ): Promise<
      Session & {
        url: string;
        peer: string;
        topic?: string;
        /** Present only for a message selected in the scheduled queue. */
        scheduledMessage?: string;
        /** Required for Web K. True for both channels and supergroups. */
        channel?: boolean;
        /** Both actions require current permission. Pin also requires silent mode. */
        canPin?: boolean;
        /** Current permission and unique dialog match for this peer. */
        canArchive?: boolean;
        canDraft?: boolean;
        /** True only in plain text mode without a reply, attachment or edit. */
        plainComposer?: boolean;
        draftText?: string;
        /** Current list membership for the one selected dialog. */
        dialogArchived?: boolean;
        exactDialogs?: number;
        /** Current posting identity and permitted free reactions for the selected peer. */
        sendAs?: string;
        /** Required for send and reply. Unknown or paid destinations are denied. */
        canSendFree?: boolean;
        /** Current server message ID editable by this user, and its author. */
        editableMessage?: string;
        editAuthor?: string;
        freeReactions?: readonly string[];
        silentPin?: boolean;
        authorized: boolean;
        online: boolean;
        tabs: number;
      }
    >;
    count(ctx: T, selector: string, signal: AbortSignal): Promise<number>;
    /** Recheck identity and availability at the control. Set the requested state, never toggle blindly. */
    submit(ctx: T, request: WebRequest, signal: AbortSignal): Promise<void>;
    verify(
      ctx: T,
      request: WebRequest,
      signal: AbortSignal
    ): Promise<
      | {
          key: string;
          /** Dialog evidence uses archived instead of a message ID. */
          message?: string;
          scheduledAt?: number;
          archived?: boolean;
          draftDate?: number;
          emptyDraft?: boolean;
          source: string;
          pending: boolean;
          /** Read from the server for the exact message before a pin change and on reconciliation. */
          pinned?: boolean;
          /** The signed-in user's individual reaction, independent of message author. */
          actor?: string;
          reaction?: string;
          chosen?: boolean;
          /** This exact operation is permitted without charges or loss of other reactions. */
          availableFree?: boolean;
          account: string;
          peer: string;
          topic?: string;
          /** Search must finish across the selected scope, with one exact match. */
          complete?: boolean;
          exactMatches?: number;
          text?: string;
          sender?: string;
          replyTo?: string;
          /** For reply, resolve the original message's peer from server evidence. */
          replyPeer?: string;
        }
      | undefined
    >;
  };
}
export declare function mountTelegramWeb<T>(
  config: WebOptions<T>,
  ready: (invoke: Invoke, signal: AbortSignal) => Promise<unknown>
): () => Promise<void>;
export declare function serveWeb(
  invoke: Invoke,
  signal: AbortSignal,
  input?: AsyncIterable<Uint8Array>,
  output?: { write(text: string): unknown }
): Promise<void>;

/** Use with a dedicated authenticated native MTProto user client. */
export declare function readWebEvidence(
  client: Pick<
    Anygram,
    'getMe' | 'getInputEntity' | 'iterDialogs' | 'getMessages' | 'invoke'
  >,
  request: WebRequest,
  signal: AbortSignal,
  observation?: {
    /** A server ID correlated to this exact send/reply intent by the host. */
    sent?: { key: string; message: string };
    /** Host confirmed this reaction is free and preserves other selections. */
    availableFree?: boolean;
  }
): ReturnType<WebOptions<unknown>['driver']['verify']>;
