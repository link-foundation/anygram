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
type DraftChange<T> = (draft: Record<string, unknown>) => T;
export declare class WorkerJournal implements JournalStore {
  constructor(directory?: string);
  readonly directory: string;
  transaction<T>(
    key: string,
    change: DraftChange<T>,
    options?: { signal?: AbortSignal }
  ): Promise<T>;
}
interface StatusText {
  parse_mode?: string;
  entities?: unknown[];
  compact?: string;
  url?: string;
}
export interface StatusRevision extends StatusText {
  revision: number;
  text: string;
  final?: boolean;
  cancel?: boolean;
  defer?: boolean;
}
export interface Delivery {
  status(text: string, options?: StatusText): string;
  claim(group: string): Promise<boolean>;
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
  senderId?: number | string;
  recheckMs?: number;
  account?: string;
  backend?: string;
  store?: JournalStore;
  captureOnly?: boolean;
  consumer?: string;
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
  trace?: (
    diagnostics: RecoveryHealth['receipts'][number]['diagnostics']
  ) => void;
  alert?: (reason: string, key?: string) => void;
  replyPolicy?: (
    update: BotUpdate | TlRequest,
    work: Delivery
  ) => MaybePromise<boolean | Disposition | void>;
  authorizeDelivery?: (
    update: BotUpdate | TlRequest,
    method: string
  ) => MaybePromise<boolean>;
  authorizeRead?: (update: BotUpdate) => MaybePromise<boolean>;
  onUpdate?: (
    update: BotUpdate | TlRequest,
    work: Delivery
  ) => MaybePromise<unknown>;
  reconcileWrite?: (item: {
    previous?: unknown;
    key: string;
    id: string;
    method: string;
    params: Parameters;
  }) => MaybePromise<
    { absent: true } | { accepted: true; value: unknown } | undefined
  >;
}
interface WindowUsage {
  windowMs: number;
  messages: number;
  requests: number;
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
  scopes: (WindowUsage & {
    second: WindowUsage;
    minute: WindowUsage;
    method?: string;
    kind: string;
    localDelayMs: number;
    skipped: number;
    estimate?: number;
    estimateWindowMs: number;
    retryReason?: string;
    serverWaitMs?: number;
    key: string;
    source: 'estimate' | 'observed';
    ageMs: number;
    peak: number;
    usage: number;
    cooldownMs: number;
  })[];
}
export interface Admission {
  run<R>(
    method: string,
    params: Parameters,
    options: { signal?: AbortSignal },
    send: () => Promise<R>
  ): Promise<R>;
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
  writer: string;
  stalled: boolean;
  offset?: number;
  offsetAt?: number;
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
    holes: string[];
    status: Coverage;
    gaps: { from: number; to: number; status: Coverage }[];
  }[];
  receipts: {
    key: string;
    stream: string;
    status: string;
    attempts: number;
    disposition?: string;
    processed: boolean;
    accepted: boolean;
    replied: boolean;
    diagnostics: {
      stage: string;
      scope: string;
      operation: string;
      attempt: number;
      retryable: boolean;
      certainty: string;
      receipt: string;
      reason: string;
    }[];
    required: boolean;
    reason?: string;
    due?: number;
    reviewAt?: number;
    retryAfter?: number;
    card?: {
      target?: string;
      revision: number;
      applied?: number;
      closed?: boolean;
    };
    markedRead?: boolean;
    acknowledgement?: string;
    intents: {
      id: string;
      status: string;
      reason?: string;
      due?: number;
      reviewAt?: number;
      retryAfter?: number;
      attempts: number;
      required: boolean;
      receipt?: {
        accepted: true;
        kind?: 'limited' | 'inline' | 'message';
        ids: string[];
        operation?: string;
      };
    }[];
  }[];
}
export interface MigrationSnapshot {
  version: 1;
  offset?: number;
  offsetAt?: number;
  created?: number;
  gaps?: {
    from: number;
    to: number;
    chat?: number | string;
    irrecoverable?: boolean;
  }[];
  cooldowns?: { method: string; params: Parameters; until: number }[];
  records: {
    update: BotUpdate;
    state?: 'processed' | 'filtered' | 'pending' | 'retired';
    required?: boolean;
    result?: unknown;
    replies?: {
      method: string;
      params: Parameters;
      value?: unknown;
      status?: 'accepted' | 'pending' | 'uncertain';
      optional?: boolean;
      due?: number;
    }[];
    effects?: {
      name: string;
      key?: string;
      status: 'started' | 'done';
      value?: unknown;
    }[];
    ack?: {
      token: string;
      part?: number;
      status?: 'waiting' | 'acknowledged' | 'escalated';
      due?: number;
      interval?: number;
      reminders?: number;
    };
    card?: { part?: number; revision?: number; closed?: boolean };
  }[];
}
export interface Recovery {
  importWork(
    snapshot: MigrationSnapshot,
    options?: { dryRun?: boolean }
  ): Promise<{ insert: string[]; existing: string[]; conflicts: string[] }>;
  transfer(from: string, to: string): MaybePromise<boolean>;
  updateStatus(key: string, request: StatusRevision): Promise<boolean>;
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

export declare function snapshotJournal(
  source: string,
  options: (
    | { output: string; checksum?: string }
    | { checksum: string; output?: string }
  ) & { signal?: AbortSignal }
): Promise<{ version: 1; sections: number; checksum: string }>;
