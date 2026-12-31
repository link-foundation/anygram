import { collectUploads, multipartBody, stringify } from './bot-api-upload.js';
import { botApiError, UnsupportedError } from './errors.js';

// Wrappergram copies own enumerable properties into its middleware context.
// Keep the prepared form local to a single invocation, including concurrent calls.
const multipart = Symbol('multipart');

export function wrappergramUploads(context, next) {
  const form = context.params?.[multipart];
  if (form) {
    context.formData = form;
    // Remaining fields would otherwise be appended to the request URL.
    context.params = {};
  }
  return next();
}

export async function requestWrappergram(
  client,
  method,
  params,
  settings,
  backend
) {
  // Every property lookup on the SDK proxy appears callable, even callApi.
  if (!/^[a-z][a-z0-9]*$/i.test(method) || method in Object.prototype) {
    throw new TypeError('Invalid Wrappergram method');
  }
  if (Object.hasOwn(params, 'suppress')) {
    throw new TypeError('Wrappergram error suppression is unavailable');
  }
  const { fields, files } = collectUploads(params);
  if (files.length && !client.middlewares?.includes(wrappergramUploads)) {
    throw new UnsupportedError(
      'Install wrappergramUploads middleware',
      backend
    );
  }
  const request = files.length
    ? { [multipart]: await multipartBody(fields, files, settings) }
    : JSON.parse(stringify(fields));
  settings.signal.throwIfAborted();
  try {
    return await client.api[method](request, { signal: settings.signal });
  } catch (cause) {
    if (cause?.method !== method || !Number.isInteger(cause.code)) {
      throw cause;
    }
    throw botApiError(
      {
        error_code: cause.code,
        description: cause.message,
        parameters: cause.payload,
      },
      { cause, method, backend }
    );
  }
}
