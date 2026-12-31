import type { BotRequestInput } from '../bot-input-types.js';
import type { RequestOptions } from '../index.js';
import type { Calls } from './api-types/index.js';

type Request<T> = object extends T
  ? [params?: BotRequestInput<T>, options?: RequestOptions]
  : [params: BotRequestInput<T>, options?: RequestOptions];

export type CheckedBotMethods = {
  readonly [K in keyof Calls]: (
    ...args: Request<Calls[K][0]>
  ) => Promise<Calls[K][1]>;
};
