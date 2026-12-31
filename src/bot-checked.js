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
import { checks } from './bot-receipts.js';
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

const objects = (items) =>
  Array.isArray(items) && Array.from(items).every(record);

function validNumber(test, value) {
  if (!Number.isSafeInteger(value)) {
    return false;
  }
  switch (test) {
    case 'integer':
      return true;
    case 'count':
      return value >= 0;
    case 'positive':
      return value > 0;
    case 'peer':
      return validBotId(Math.abs(value));
    default:
      return false;
  }
}

function validField(test, value) {
  switch (test) {
    case 'bool':
      return typeof value === 'boolean';
    case 'string':
      return typeof value === 'string';
    case 'objects':
      return objects(value);
    case 'matrix':
      return Array.isArray(value) && Array.from(value).every(objects);
    case 'true':
      return value === true;
    case 'false':
      return value === false;
    case 'text':
      return typeof value === 'string' && value.length > 0;
    default:
      return validNumber(test, value);
  }
}

function validMutation(name, params, result) {
  return (
    !checks[name] ||
    checks[name].every(([path, test, key]) => {
      const value = path
        .split('.')
        .reduce(
          (item, field) =>
            record(item) && Object.hasOwn(item, field)
              ? item[field]
              : undefined,
          result
        );
      return validField(test, value) && (!key || value === params[key]);
    })
  );
}

function validEvidence(name, params, value) {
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
      return validMutation(name, params, value);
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
      !validEvidence(name, payload, result) ||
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
