import {
  addressedSend,
  checkSentMessage,
  editTarget,
  checkEdit,
} from './bot-destination.js';
import { bindings } from './bot-bindings.js';
import { TelegramError } from './errors.js';
import { validBotId, validBotResult } from './portable.js';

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

const transports = new WeakMap();
const methods = Object.create(null);
for (const binding of bindings) {
  const [name, kind, ...required] = binding.split(' ');
  methods[name] = async function (params = {}, options) {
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
    const destination = kind === '7' && addressedSend(payload);
    const edit = kind === '6' && editTarget(payload);
    const result = await transports.get(this)(name, payload, options);
    if (!validBotResult(edit || Number(kind), resultKind(result))) {
      throw new TelegramError('Bot API returned an unexpected result', {
        type: 'INVALID_RESPONSE',
      });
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
