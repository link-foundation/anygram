export type RecordFormat = 'lino' | 'json';
export declare function encodeRecord(
  value: unknown,
  format?: RecordFormat
): string;
export declare function decodeRecord(
  text: string,
  format?: RecordFormat
): unknown;
