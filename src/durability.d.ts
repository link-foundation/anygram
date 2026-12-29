import type { BotUpdate, Parameters, TlRequest } from './index.js';

type MaybePromise<T> = Promise<T> | T;
type Disposition =
  | 'filtered'
  | 'unsupported'
  | 'unauthorized'
  | 'cancelled'
  | 'no-reply';
export interface JournalStore {
  transaction<T>(
    key: string,
    change: (draft: Record<string, unknown>) => T
  ): MaybePromise<T>;
}
export declare class FileJournal implements JournalStore {
  constructor(directory?: string);
  readonly directory: string;
  transaction<T>(key: string, change: (draft: Record<string, unknown>) => T): T;
}
export interface Delivery {
  readonly key: string;
  readonly signal?: AbortSignal;
  requireReply(required?: boolean): void;
  disposition(status: Disposition): void;
  result(value: unknown): void;
  intent(
    method: string,
    params: Parameters,
    options?: { deadline?: number; optional?: boolean }
  ): void;
  reply(text: string, options?: Parameters): void;
  progress(text: string, options?: Parameters): void;
  acknowledge(options?: { interval?: number; reminders?: number }): void;
  effect<T>(
    name: string,
    run: (key: string) => MaybePromise<T>,
    reconcile?: (
      key: string
    ) => MaybePromise<{ absent: true } | { value: T } | undefined>
  ): Promise<T>;
}
export interface DurabilityOptions {
  directory?: string;
  account?: string;
  backend?: string;
  store?: JournalStore;
  captureOnly?: boolean;
  maxAttempts?: number;
  maxQueue?: number;
  maxUploadBytes?: number;
  leaseMs?: number;
  intervalMs?: number;
  retentionMs?: number;
  gapMs?: number;
  duplicateRisk?: 'hold' | 'retry';
  now?: () => number;
  random?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => MaybePromise<void>;
  alert?: (reason: string, key?: string) => void;
  replyPolicy?: (
    update: BotUpdate | TlRequest,
    work: Delivery
  ) => MaybePromise<boolean | Disposition | void>;
  authorizeRead?: (update: BotUpdate) => MaybePromise<boolean>;
  onUpdate?: (
    update: BotUpdate | TlRequest,
    work: Delivery
  ) => MaybePromise<unknown>;
  reconcileWrite?: (item: {
    key: string;
    id: string;
    method: string;
    params: Parameters;
  }) => MaybePromise<
    { absent: true } | { accepted: true; value: unknown } | undefined
  >;
}
export interface AdmissionHealth {
  requests: number;
  messages: number;
  remote429: number;
  floodWaits: number;
  throttles: number;
  queued: number;
  skipped: number;
  sdkAttempts: 'unknown';
  stableAccount: boolean;
  scopes: {
    key: string;
    source: 'estimate' | 'observed';
    ageMs: number;
    peak: number;
    usage: number;
    cooldownMs: number;
  }[];
}
export interface Admission {
  health(): MaybePromise<AdmissionHealth>;
}
export interface ArchiveRecord {
  update: BotUpdate;
  [key: string]: unknown;
}
export interface HistoryOptions {
  chat: string | number;
  key: string;
  consent: true;
  allowlist: (string | number)[];
  credential: unknown;
  maxPages?: number;
  limit?: number;
  overlap?: number;
  source: {
    authorize(
      chat: string | number,
      credential: unknown,
      update?: BotUpdate
    ): MaybePromise<boolean>;
    page(query: {
      from: number;
      to: number;
      chat: string | number;
      credential: unknown;
      cursor?: string;
      limit: number;
      overlap: number;
    }): MaybePromise<{
      records: ArchiveRecord[];
      next?: string;
      complete?: boolean;
      irrecoverable?: boolean;
    }>;
    verify(
      record: ArchiveRecord,
      context: { chat: string | number; credential: unknown; now: number }
    ): MaybePromise<boolean>;
    priorEffect(key: string, update: BotUpdate): MaybePromise<boolean>;
  };
}
export type Coverage = 'unknown' | 'complete' | 'pending' | 'irrecoverable';
export interface RecoveryHealth {
  limits: AdmissionHealth;
  offset?: number;
  lastIntake?: number;
  connectionFailure?: number;
  retentionAlert: boolean;
  counts: Record<string, number>;
  pending: number;
  oldestPending?: number;
  gaps: {
    key: string;
    from: number;
    to: number;
    status: Coverage;
    scope?: string;
  }[];
  chats: {
    key: string;
    seen?: string;
    processed?: string;
    status: Coverage;
    gaps: { from: number; to: number; status: Coverage }[];
  }[];
  receipts: {
    key: string;
    stream: string;
    status: string;
    attempts: number;
    disposition?: string;
    required: boolean;
    reason?: string;
    markedRead?: boolean;
    acknowledgement?: string;
    intents: {
      id: string;
      status: string;
      reason?: string;
      attempts: number;
      required: boolean;
      receipt?: { accepted: true; ids: string[]; operation?: string };
    }[];
  }[];
}
export interface Recovery {
  capture(batch: (BotUpdate | TlRequest)[]): Promise<number | undefined>;
  receive(update: BotUpdate | TlRequest): Promise<unknown>;
  health(): Promise<RecoveryHealth>;
  reconcile(options?: { signal?: AbortSignal }): Promise<void>;
  start(): Promise<void> | undefined;
  stop(): void;
  wake(): Promise<void>;
  gap(
    from: number,
    to: number,
    options?: { chat?: number | string; irrecoverable?: boolean }
  ): MaybePromise<string>;
  backfill(options: HistoryOptions): Promise<Coverage>;
  importReceipt(
    update: BotUpdate,
    receipt: {
      result?: unknown;
      required?: boolean;
      replies?: { method: string; params: Parameters; value: unknown }[];
    }
  ): Promise<boolean>;
  markRead(key: string): Promise<unknown>;
  replay(
    key: string,
    options?: { duplicateRisk?: boolean }
  ): MaybePromise<void>;
}
