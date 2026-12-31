export interface TextFileOptions {
  /** UTF-8 byte limit, from 1 through 16 MiB. Defaults to 16 MiB. */
  maxBytes?: number;
  /** Require a regular file, strict UTF-8 and owner-only POSIX access. */
  privateFile?: boolean;
  signal?: AbortSignal;
}
/** Read raw bytes with the same file ownership and size checks, without UTF-8 decoding. */
export declare function readBytesFile(
  path: string | URL,
  options: TextFileOptions & { maxBytes: number }
): Promise<Uint8Array>;
export declare function readTextFile(
  path: string | URL,
  options?: TextFileOptions
): Promise<string>;
/** A missing file returns the empty string. Decode all existing files, including empty files. */
export declare function loadSessionFile(
  path: string | URL,
  options?: TextFileOptions,
  decode?: (text: string) => string
): Promise<string>;
export interface SessionStore {
  load(options?: Pick<TextFileOptions, 'signal'>): Promise<string>;
  save(session: string): Promise<void>;
}
export declare class FileSessionStore implements SessionStore {
  constructor(path: string, options?: Pick<TextFileOptions, 'maxBytes'>);
  path: string;
  readonly maxBytes: number;
  load(options?: Pick<TextFileOptions, 'signal'>): Promise<string>;
  save(session: string): Promise<void>;
}
