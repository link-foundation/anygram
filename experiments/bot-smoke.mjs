// Dedicated, idle test bot only. Never print provider data or exception text.
import { pathToFileURL } from 'node:url';
import { BotApi } from '../src/bot-api.js';
import { validBotId } from '../src/portable.js';

export async function smoke(
  { ANYGRAM_SMOKE_TOKEN: token, ANYGRAM_SMOKE_ID: id },
  fetcher
) {
  if (
    typeof id !== 'string' ||
    !/^[1-9]\d{0,15}$/u.test(id) ||
    !validBotId(Number(id)) ||
    typeof token !== 'string' ||
    !/^[1-9]\d*:[A-Za-z0-9_-]{30,64}$/u.test(token) ||
    !token.startsWith(`${id}:`)
  ) {
    return 'failed configuration';
  }
  let stage = 'getMe';
  try {
    const api = new BotApi({
      token,
      durability: false,
      timeout: 10000,
      maxResponseBytes: 65536,
      fetch: (url, options) => fetcher(url, { ...options, redirect: 'error' }),
    });
    if ((await api.methods.getMe()).id !== Number(id)) {
      return 'failed identity';
    }
    stage = 'getWebhookInfo';
    const info = await api.methods.getWebhookInfo();
    if (
      info.url !== '' ||
      info.pending_update_count !== 0 ||
      info.has_custom_certificate
    ) {
      return 'failed isolation';
    }
    stage = 'getMyCommands';
    await api.methods.getMyCommands();
    return 'passed getMe getWebhookInfo getMyCommands';
  } catch {
    return `failed ${stage}`;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const result = await smoke(process.env, globalThis.fetch);
  console.log(result);
  if (!result.startsWith('passed ')) {
    process.exitCode = 1;
  }
}
