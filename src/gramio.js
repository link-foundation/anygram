import { taskContext } from './task-context.js';
import { UnsupportedError } from './errors.js';

const signals = taskContext();
const configured = new WeakSet();

// GramIO reads one shared fetchOptions object on every request. A getter
// lets concurrent API calls use separate lifetimes without patching fetch.
export function gramioOptions(options = {}) {
  const api = options.api ?? {};
  const initial = api.fetchOptions?.signal;
  const fetchOptions = {
    ...api.fetchOptions,
    redirect: 'error',
    get signal() {
      const signal = signals.current()?.value;
      return signal && initial
        ? globalThis.AbortSignal.any([signal, initial])
        : (signal ?? initial);
    },
  };
  configured.add(fetchOptions);
  return {
    ...options,
    api: { ...api, fetchOptions },
    plugins: { ...options.plugins, format: false },
  };
}

export function gramioCall(client, signal, call) {
  if (!configured.has(client.options?.api?.fetchOptions)) {
    throw new UnsupportedError('Initialize with gramioOptions', 'gramio');
  }
  return signals.run(signal, call);
}
