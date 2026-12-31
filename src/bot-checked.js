import {
  addressedSend,
  matchesPeer,
  transferCount,
  completeTransfer,
  checkSentMessage,
  checkAlbum,
  editTarget,
  checkEdit,
} from './bot-destination.js';
import { bindings } from './bot-bindings.js';
import { TelegramError } from './errors.js';
import { validAlbumSize, validBotId, validBotResult } from './portable.js';

const record = (item) =>
  item !== null && typeof item === 'object' && !Array.isArray(item);

export function checkedBotIdentity(me) {
  if (
    !record(me) ||
    me.is_bot !== true ||
    !Number.isSafeInteger(me.id) ||
    !validBotId(me.id)
  ) {
    throw new TelegramError('Invalid bot identity', {
      type: 'INVALID_RESPONSE',
    });
  }
  return me;
}

function validLookup(name, params, value) {
  switch (name) {
    case 'getChat':
      return matchesPeer(value, params.chat_id, true);
    case 'getChatMember':
      return (
        Number.isSafeInteger(value.user?.id) &&
        validBotId(value.user.id) &&
        value.user.id === params.user_id
      );
    case 'getBusinessConnection':
      return (
        typeof value.id === 'string' &&
        value.id.length > 0 &&
        value.id === params.business_connection_id
      );
    case 'getFile':
      return [value.file_id, value.file_unique_id].every(
        (id) => typeof id === 'string' && id.length > 0
      );
    default:
      return true;
  }
}

function resultKind(value) {
  if (value === true) {
    return 1;
  }
  if (Number.isSafeInteger(value)) {
    return 2;
  }
  if (typeof value === 'string') {
    return 3;
  }
  if (record(value)) {
    return 4;
  }
  return Array.isArray(value) && value.every(record) ? 5 : 0;
}

function parameters(params, required) {
  if (!record(params)) {
    throw new TypeError('Expected Bot API named parameters');
  }
  const payload = { ...params };
  for (const key of required) {
    if (
      !Object.hasOwn(payload, key) ||
      payload[key] === null ||
      payload[key] === undefined
    ) {
      throw new TypeError(`Missing Bot API parameter ${key}`);
    }
  }
  return payload;
}

function requireAlbum(media) {
  if (
    !Array.isArray(media) ||
    !validAlbumSize(media.length) ||
    !Array.from(media).every(record)
  ) {
    throw new TypeError('Expected two to ten album items');
  }
}

const transports = new WeakMap();
const methods = Object.create(null);
for (const binding of bindings) {
  const [name, kind, ...required] = binding.split(' ');
  methods[name] = async function (params = {}, options) {
    const payload = parameters(params, required);
    const transfers = transferCount(name, payload);
    const destination = kind === '7' && addressedSend(payload);
    const edit =
      (kind === '6' || name === 'editMessageChecklist') && editTarget(payload);
    const album = name === 'sendMediaGroup';
    if (album) {
      requireAlbum(payload.media);
    }
    const result = await transports.get(this)(name, { ...payload }, options);
    if (
      !validBotResult(edit || Number(kind), resultKind(result)) ||
      !validLookup(name, payload, result) ||
      (transfers > 0 && !completeTransfer(result, transfers))
    ) {
      throw new TelegramError('Bot API returned an unexpected result', {
        type: 'INVALID_RESPONSE',
      });
    }
    if (album) {
      checkAlbum(result, payload);
    }
    if (edit === 4) {
      checkEdit(result, payload);
    }
    if (destination) {
      checkSentMessage(result, destination, name === 'sendMessage');
    }
    return name === 'getMe' ? checkedBotIdentity(result) : result;
  };
}
Object.freeze(methods);

export function checkedBotMethods(call) {
  const client = Object.freeze(Object.create(methods));
  transports.set(client, call);
  return client;
}
