import type { Admission, JournalStore } from './durability.js';
export type WebRequest = Readonly<
  {
    key: string;
    account: string;
    client: 'a' | 'k';
    peer: string;
    topic?: string;
  } & (
    | { operation: 'inspect'; message: string }
    | { operation: 'send'; text: string; write: true }
    | {
        operation: 'edit' | 'reply';
        message: string;
        text: string;
        write: true;
      }
  )
>;
export type WebResult =
  | { key: string; state: 'verified'; message: string; replyTo?: string }
  | { key: string; state: 'uncertain' };
type Invoke = (request: WebRequest, signal?: AbortSignal) => Promise<WebResult>;
type Session = { account: string; profile: string; build: string };
export interface WebOptions<T> extends Session {
  client: 'a' | 'k';
  enabled: boolean;
  role: 'user';
  operations: WebRequest['operation'][];
  store?: JournalStore;
  pacing: Pick<Admission, 'run'>;
  page?: {
    on(event: 'crash' | 'close', listener: () => void): unknown;
    off(event: 'crash' | 'close', listener: () => void): unknown;
    isClosed(): boolean;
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
      signal: AbortSignal
    ): Promise<
      Session & {
        url: string;
        peer: string;
        topic?: string;
        /** Required for Web K. True for both channels and supergroups. */
        channel?: boolean;
        authorized: boolean;
        online: boolean;
        tabs: number;
      }
    >;
    count(ctx: T, selector: string, signal: AbortSignal): Promise<number>;
    submit(ctx: T, request: WebRequest, signal: AbortSignal): Promise<void>;
    verify(
      ctx: T,
      request: WebRequest,
      signal: AbortSignal
    ): Promise<
      | {
          key: string;
          message: string;
          source: string;
          pending: boolean;
          account: string;
          peer: string;
          topic?: string;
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
