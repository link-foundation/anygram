import { requireOption } from './options.js';

// Filter changes survive later polling and webhook requests. An omitted field
// preserves the previous setting, whereas an empty list restores the default.
export function updateFilter(o) {
  const list = o.allowedUpdates;
  if (list === undefined) {
    return {};
  }
  requireOption(['listen', 'webhook set'].includes(o.command));
  requireOption(o.write || o.dryRun);
  const names = list === 'default' ? [] : list.split(',');
  requireOption(
    names.length <= 128 &&
      new Set(names).size === names.length &&
      names.every(
        (name) => name !== 'default' && /^[a-z][a-z0-9_]{0,63}$/.test(name)
      )
  );
  return { allowed_updates: names };
}

export function webhookTarget(o, env, key) {
  const configured = env[`${key}WEBHOOK_URL`];
  const secret = env[`${key}WEBHOOK_SECRET`];
  requireOption(o.url === undefined || configured === undefined);
  const url = o.url ?? configured;
  requireOption(
    typeof url === 'string' &&
      /^https:\/\/[^/\s]/i.test(url) &&
      !/[\s\\#]/.test(url)
  );
  requireOption(globalThis.URL.canParse(url));
  const target = new globalThis.URL(url);
  requireOption(!target.username && !target.password);
  if (secret !== undefined) {
    requireOption(/^[A-Za-z0-9_-]{1,256}$/.test(secret));
  }
  return { url, ...(secret !== undefined && { secret_token: secret }) };
}

// Webhook paths, server IP addresses and provider messages may be sensitive.
export function webhookInfo(info) {
  if (typeof info?.url !== 'string') {
    throw new Error('Invalid webhook response');
  }
  const result = { configured: info.url !== '' };
  for (const field of [
    'pending_update_count',
    'last_error_date',
    'last_synchronization_error_date',
    'max_connections',
  ]) {
    if (Number.isSafeInteger(info[field]) && info[field] >= 0) {
      result[field] = info[field];
    }
  }
  if (typeof info.has_custom_certificate === 'boolean') {
    result.has_custom_certificate = info.has_custom_certificate;
  }
  if (
    Array.isArray(info.allowed_updates) &&
    info.allowed_updates.every(
      (name) => typeof name === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(name)
    )
  ) {
    result.allowed_updates = info.allowed_updates;
  }
  return result;
}

export async function webhookChange(response) {
  if ((await response) !== true) {
    throw new Error('Unconfirmed webhook change');
  }
  return true;
}
