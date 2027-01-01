import {
  archive,
  confirmContacts,
  previewContacts,
} from './telegram-archive.mjs';
import { archivePeer } from './telegram-peer.mjs';
import { positive } from '../src/telegram-id.js';
import { beforeSend } from '../src/pacing.js';
import { samePeerId } from '../src/account-message-id.js';

function check(ok) {
  if (!ok) {
    throw new TypeError('Invalid contact scope');
  }
}

// Only merge evidence for one exact numeric peer. No identity is inferred
// from a display name or an unlinked @mention.
export async function chatUsers(
  { client, signal },
  chat,
  { limit = 10000, participants = 10000 } = {}
) {
  check(
    Number.isInteger(participants) && participants > 0 && participants <= 10000
  );
  const peer = await archivePeer(client, chat, signal);
  const { source, boundary, users } = await archive(client, peer.source, {
    signal,
    full: true,
    limit,
  });
  check(source === peer.source);
  const people = new Map(users.map((row) => [row.id, row]));
  let visibility = 'visible-end';
  try {
    const members = await client.getParticipants(peer.input, {
      signal,
      limit: participants + 1,
    });
    if (members.length > participants) {
      visibility = 'limit';
    } else if (members.total > members.length) {
      visibility = 'partial';
    }
    for (const member of members.slice(0, participants)) {
      const id = String(member.id);
      check(positive(id) && samePeerId(id, member.id));
      const person = people.get(id) ?? { id, evidence: [] };
      person.evidence.push({ source: 'participant' });
      people.set(id, person);
    }
  } catch (error) {
    signal?.throwIfAborted();
    if (
      !['CHAT_ADMIN_REQUIRED', 'CHAT_PARTICIPANTS_FORBIDDEN'].includes(
        error.type
      )
    ) {
      throw error;
    }
    visibility = 'hidden';
  }
  return {
    source,
    users: [...people.values()],
    boundary,
    visibility,
    completeMembership: false,
  };
}

function eligible(user, id, account) {
  check(
    user.className === 'User' &&
      positive(id) &&
      samePeerId(user.id, id) &&
      account !== id
  );
  check(
    ![
      'self',
      'bot',
      'deleted',
      'scam',
      'fake',
      'support',
      'contact',
      'min',
    ].some((flag) => user[flag])
  );
  check(samePeerId(user.accessHash, user.accessHash));
}
async function plan(ctx, chat, ids) {
  const { client, Api, account, signal } = ctx;
  check(Array.isArray(ids) && ids.length > 0 && ids.length <= 100);
  const scope = await chatUsers(ctx, chat);
  const visible = new Set(scope.users.map((row) => row.id));
  const requests = [];
  for (const id of new Set(ids)) {
    check(positive(id) && visible.has(id));
    const user = await client.getEntity(id, { signal });
    eligible(user, id, account);
    const request = new Api.contacts.AddContact({
      id: new Api.InputUser({
        userId: BigInt(id),
        accessHash: BigInt(user.accessHash),
      }),
      firstName: `User ${id}`,
      lastName: '',
      phone: '',
      addPhonePrivacyException: false,
    });
    request.getBytes();
    requests.push(request);
  }
  return { scope, requests };
}
async function readback({ client, Api, signal }, ids) {
  const result = await client.invoke(
    new Api.contacts.GetContacts({ hash: 0n }),
    { signal }
  );
  signal?.throwIfAborted();
  check(
    result.className === 'contacts.Contacts' && Array.isArray(result.contacts)
  );
  const found = new Set();
  for (const contact of result.contacts) {
    const id = String(contact.userId);
    check(
      contact.className === 'Contact' &&
        positive(id) &&
        samePeerId(contact.userId, id)
    );
    found.add(id);
  }
  return ids.filter((id) => found.has(id));
}

export async function contacts(
  ctx,
  { store, authorize, now = Date.now },
  input
) {
  const { signal, client, account, scoped } = ctx;
  check(store && scoped.pacing?.journal && typeof authorize === 'function');
  if (input.key === undefined) {
    check(input.confirm === undefined && input.inspectOnly === undefined);
    const ids = Array.isArray(input.selected) ? [...input.selected] : [];
    const { scope } = await plan(ctx, input.chat, ids);
    return previewContacts(store, account, scope, ids, now());
  }
  check(input.selected === undefined && input.chat === undefined);
  const permit = async (intent, phase) => {
    signal?.throwIfAborted();
    check((await authorize(intent, phase)) === true);
    signal?.throwIfAborted();
    if (phase === 'submit') {
      check(now() < intent.expires);
    }
  };
  const inspect = async (ids, key, intent) => {
    await permit(intent, 'reconcile');
    return readback(ctx, ids);
  };
  const apply = async (ids, key, intent) => {
    await permit(intent, 'submit');
    const { requests } = await plan(ctx, intent.source, ids);
    for (const request of requests) {
      await beforeSend.run(
        () =>
          beforeSend.run(
            () => {},
            () => permit(intent, 'submit')
          ),
        () => client.invoke(request, { signal })
      );
    }
    return inspect(ids, key, intent);
  };
  check(input.inspectOnly === undefined || input.inspectOnly === true);
  return confirmContacts(store, account, input.key, {
    now: now(),
    confirm: input.confirm,
    ...(input.inspectOnly ? { inspect } : { apply }),
  });
}
