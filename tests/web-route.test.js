import { EventEmitter } from 'node:events';
import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { mountTelegramWeb, serveWeb } from '../src/web.js';

const fixture = (client) => {
  const request = {
    account: '1',
    key: 'change',
    peer: '-1000000000123',
    topic: '5',
    operation: 'edit',
    message: '7',
    text: '🙂',
    write: true,
    client,
  };
  const url = `https://web.telegram.org/${client}/`;
  const session = {
    account: '1',
    build: 'one',
    profile: 'private',
    peer: '-1000000000123',
    topic: '5',
    tabs: 1,
    channel: true,
    authorized: true,
    sendAs: '1',
    canSendFree: true,
    editableMessage: '7',
    editAuthor: '1',
    freeReactions: ['🙂', '👍'],
    online: true,
    url,
  };
  const item = { ...request, sender: '1', source: 'server', pending: false };
  const journal = new Map();
  const trace = [];
  let trigger;
  const options = {
    account: '1',
    profile: 'private',
    role: 'user',
    enabled: true,
    operations: ['edit'],
    build: 'one',
    client,
    commander: {
      pageTrigger(t) {
        trigger = t;
        return () => {
          trigger = undefined;
        };
      },
    },
    store: {
      transaction(key, change) {
        const state = journal.get(key) ?? {};
        journal.set(key, state);
        return change(state);
      },
    },
    pacing: {
      run(method, params, o, fn) {
        trace.push(method);
        return fn();
      },
    },
    driver: {
      inspect: () => session,
      count: (_, selector) => {
        assert.ok(
          selector.includes(client === 'a' ? 'data-message-id' : 'data-mid')
        );
        return 1;
      },
      submit: () => trace.push('submit'),
      verify: () => item,
    },
  };
  async function run(task, abort = new globalThis.AbortController()) {
    let failure;
    const close = mountTelegramWeb(options, async (...args) => {
      try {
        await task(...args);
      } catch (error) {
        failure = error;
        throw error;
      }
    });
    assert.ok(trigger.condition({ url }));
    assert.ok(!trigger.condition({ url: 'https://example.org/a/' }));
    try {
      await trigger.action({ abortSignal: abort.signal });
    } catch (error) {
      throw failure ?? error;
    } finally {
      await close();
      assert.equal(trigger, undefined);
    }
  }
  return { request, options, session, item, trace, run, journal };
};
for (const client of ['a', 'k']) {
  it(`web ${client} rejects conflicting peer kinds and non-cloud IDs before submission`, async () => {
    const { request, session, run, trace } = fixture(client);
    await run(async (invoke) => {
      for (const peer of [
        '-1000000000000',
        '-1997852516353',
        '-4000000000001',
        '1099511627776',
      ]) {
        await assert.rejects(invoke({ ...request, peer }), {
          reason: 'invalid-target',
        });
      }
      session.channel = false;
      await assert.rejects(invoke(request), { reason: 'wrong-target' });
    });
    assert.ok(!trace.includes('submit'));
  });
  it(`web ${client} protects existing drafts and reconciles a lost sync without sending`, async () => {
    const { request, session, run, options, trace, journal } = fixture(client);
    delete session.topic;
    Object.assign(session, {
      exactDialogs: 1,
      canDraft: true,
      plainComposer: true,
      draftText: '',
    });
    delete request.topic;
    delete request.message;
    request.operation = 'draft';
    options.operations = ['draft'];
    const before = {
      key: request.key,
      peer: request.peer,
      account: request.account,
      source: 'server',
      pending: false,
    };
    const synced = { ...before, text: request.text, draftDate: 12 };
    let evidence;
    options.driver.verify = () => evidence;
    options.driver.submit = () => {
      assert.ok([...journal.values()][0].fingerprint);
      trace.push('typed');
      session.draftText = request.text;
      throw new Error('disconnect');
    };
    await run(async (invoke) => {
      for (const patch of [
        { write: false },
        { text: '' },
        { topic: '7' },
        { message: '7' },
      ]) {
        await assert.rejects(invoke({ ...request, ...patch }));
      }
      for (const patch of [
        { canDraft: false },
        { plainComposer: false },
        { draftText: 'existing' },
      ]) {
        const saved = { ...session };
        Object.assign(session, patch);
        await assert.rejects(invoke(request), { reason: 'draft-unavailable' });
        Object.assign(session, saved);
      }
      for (const patch of [
        { emptyDraft: false },
        { source: 'cache' },
        { peer: '3' },
        { pending: true },
        { text: 'existing' },
      ]) {
        evidence = { ...before, emptyDraft: true, ...patch };
        await assert.rejects(invoke(request), { reason: 'draft-not-empty' });
      }
      evidence = { ...before, emptyDraft: true };
      assert.equal((await invoke(request)).state, 'uncertain');
    });
    await run(async (invoke) => {
      for (const patch of [
        { text: 'other' },
        { source: 'cache' },
        { emptyDraft: true },
        { draftDate: 0 },
        { pending: true },
        { peer: '-99' },
        { message: '7' },
      ]) {
        evidence = { ...synced, ...patch };
        assert.equal((await invoke(request)).state, 'uncertain');
      }
      evidence = synced;
      session.draftText = 'newer';
      assert.equal((await invoke(request)).state, 'uncertain');
      session.draftText = request.text;
      const result = {
        key: request.key,
        peer: request.peer,
        state: 'verified',
        draftDate: 12,
      };
      assert.deepEqual(await invoke(request), result);
      assert.deepEqual(await invoke(request), result);
      await assert.rejects(invoke({ ...request, text: 'different' }), {
        reason: 'intent-conflict',
      });
      assert.deepEqual(
        trace.filter((name) => name !== 'getPeerDialogs'),
        ['saveDraft', 'typed']
      );
      assert.ok(!JSON.stringify([...journal.values()]).includes(request.text));
    });
  });

  it(`web ${client} isolates returned receipts and rejects corrupt journal entries`, async () => {
    const { request, run, trace, journal } = fixture(client);
    const expected = { key: request.key, state: 'verified', message: '7' };
    await run(async (invoke) => {
      const result = await invoke(request);
      result.message = '8';
      assert.deepEqual(await invoke(request), expected);
    });
    const [entry] = journal.values();
    await run(async (invoke) => {
      for (const patch of [
        { key: 'other' },
        { message: '8' },
        { peer: '-101' },
        { state: 'pending' },
      ]) {
        entry.result = { ...expected, ...patch };
        assert.deepEqual(await invoke(request), {
          key: request.key,
          state: 'uncertain',
        });
      }
      entry.result = { ...expected, privateData: 'omit' };
      assert.deepEqual(await invoke(request), expected);
      delete entry.fingerprint;
      await assert.rejects(invoke(request), { reason: 'intent-conflict' });
    });
    assert.equal(trace.filter((step) => step === 'submit').length, 1);
  });

  it(`web ${client} compares one selected dialog with fresh list membership`, async () => {
    const { options, session, item, run, trace } = fixture(client);
    options.operations = ['dialogs'];
    const request = {
      operation: 'dialogs',
      account: '1',
      peer: '-1000000000123',
      client,
      key: 'change',
    };
    delete session.topic;
    delete item.topic;
    delete item.message;
    await run(async (invoke) => {
      for (const patch of [
        { write: true },
        { message: '1' },
        { topic: '2' },
        { text: 'x' },
      ]) {
        await assert.rejects(invoke({ ...request, ...patch }));
      }
      session.exactDialogs = 2;
      await assert.rejects(invoke(request), { reason: 'ambiguous-dialog' });
      session.exactDialogs = 1;
      for (const archived of [false, true]) {
        item.archived = archived;
        session.dialogArchived = !archived;
        assert.equal((await invoke(request)).state, 'uncertain');
        session.dialogArchived = archived;
        assert.deepEqual(await invoke(request), {
          key: 'change',
          state: 'verified',
          peer: '-1000000000123',
          archived,
        });
      }
      for (const patch of [
        { source: 'cache' },
        { peer: '-101' },
        { message: '1' },
        { topic: '1' },
        { archived: 1 },
      ]) {
        options.driver.verify = () => ({ ...item, ...patch });
        assert.equal((await invoke(request)).state, 'uncertain');
      }
      assert.deepEqual(trace, Array(9).fill('getPeerDialogs'));
    });
  });

  it(`web ${client} isolates a scheduled item from the same ID in history`, async () => {
    const { request, options, session, item, run, trace } = fixture(client);
    options.operations = ['inspect', 'schedule'];
    const read = {
      ...request,
      operation: 'schedule',
      text: undefined,
      write: false,
    };
    await run(async (invoke) => {
      await assert.rejects(invoke({ ...read, write: true }));
      await assert.rejects(invoke({ ...read, text: 'never send' }));
      await assert.rejects(invoke(read), { reason: 'wrong-view' });
      session.scheduledMessage = '8';
      await assert.rejects(invoke(read), { reason: 'wrong-view' });
      session.scheduledMessage = '7';
      await assert.rejects(invoke({ ...read, operation: 'inspect' }), {
        reason: 'wrong-view',
      });
      assert.equal((await invoke(read)).state, 'uncertain');
      item.scheduledAt = 2147483646;
      assert.deepEqual(await invoke(read), {
        key: read.key,
        state: 'verified',
        message: '7',
        scheduledAt: 2147483646,
      });
      item.scheduledAt = 0;
      assert.equal((await invoke(read)).state, 'uncertain');
      assert.deepEqual(trace, Array(3).fill('getScheduledMessages'));
    });
  });
  it(`web ${client} checks the selected thread and rereads the same reply without submitting`, async () => {
    const { request, options, item, session, run, trace } = fixture(client);
    options.operations = ['thread'];
    const read = {
      ...request,
      operation: 'thread',
      text: undefined,
      write: false,
    };
    await run(async (invoke) => {
      for (const patch of [
        { topic: undefined },
        { topic: '7' },
        { topic: '8' },
        { write: true },
        { text: 'no' },
      ]) {
        await assert.rejects(invoke({ ...read, ...patch }));
      }
      assert.deepEqual(await invoke(read), {
        state: 'verified',
        key: request.key,
        message: '7',
        topic: '5',
      });
      item.topic = '4';
      assert.equal((await invoke(read)).state, 'uncertain');
      session.topic = '4';
      await assert.rejects(invoke(read), { reason: 'wrong-target' });
      assert.deepEqual(trace, ['getReplies', 'getReplies']);
    });
  });
  it(`web ${client} refreshes an inspection across mounts while keeping its target bound`, async () => {
    const { request, options, item, run, trace } = fixture(client);
    request.operation = 'inspect';
    delete request.write;
    delete request.text;
    options.operations = ['inspect'];
    const verified = { state: 'verified', key: request.key, message: '7' };
    await run(async (invoke) =>
      assert.deepEqual(await invoke(request), verified)
    );
    await run(async (invoke) => {
      item.source = 'cache';
      assert.equal((await invoke(request)).state, 'uncertain');
      item.source = 'server';
      item.message = '8';
      assert.equal((await invoke(request)).state, 'uncertain');
      await assert.rejects(invoke({ ...request, message: '8' }), {
        reason: 'intent-conflict',
      });
      item.message = '7';
      assert.deepEqual(await invoke(request), verified);
    });
    assert.deepEqual(trace, Array(4).fill('getMessages'));
  });
  it(`web ${client} respects revocation while persisting read intent`, async () => {
    const { request, options, run, trace } = fixture(client);
    request.operation = 'inspect';
    delete request.write;
    delete request.text;
    options.operations = ['inspect'];
    const transaction = options.store.transaction;
    options.store.transaction = (key, change) =>
      transaction(key, (state) => {
        const result = change(state);
        if (state.fingerprint) {
          options.enabled = false;
        }
        return result;
      });
    options.driver.verify = () => trace.push('verify');
    await run(async (invoke) =>
      assert.equal((await invoke(request)).state, 'uncertain')
    );
    assert.deepEqual(trace, ['getMessages']);
  });
  it(`web ${client} rejects unpaired surrogates before opening a target`, async () => {
    const { request, options, run, trace } = fixture(client);
    options.driver.inspect = () => trace.push('inspect');
    await run(async (invoke) => {
      await assert.rejects(invoke({ ...request, key: 'x\ud800' }), {
        reason: 'missing-intent',
      });
      for (const operation of ['edit', 'send', 'reply']) {
        options.operations = [operation];
        const message = operation === 'send' ? undefined : '7';
        await assert.rejects(
          invoke({ ...request, operation, message, text: '\udc00' }),
          { reason: 'write-consent' }
        );
      }
    });
    assert.deepEqual(trace, []);
  });
  it(`web ${client} resolves a unique exact search with fresh server and page evidence`, async () => {
    const { request, options, item, run, trace } = fixture(client);
    request.operation = 'search';
    delete request.write;
    delete request.message;
    options.operations = ['search'];
    Object.assign(item, {
      exactMatches: 1,
      complete: true,
      sender: '9',
      replyTo: '1',
    });
    const valid = { ...item };
    await run(async (invoke) => {
      for (const patch of [
        { text: '' },
        { write: true },
        { message: '7' },
        { text: '\ud800' },
      ]) {
        await assert.rejects(invoke({ ...request, ...patch }));
      }
      for (const patch of [
        { pending: true },
        { source: 'cache' },
        { message: '-3' },
        { text: '🙂 ' },
        { exactMatches: 2 },
        { exactMatches: undefined },
        { complete: false },
        { topic: '6' },
      ]) {
        Object.assign(item, valid, patch);
        assert.equal((await invoke(request)).state, 'uncertain');
      }
      Object.assign(item, valid);
      assert.deepEqual(await invoke(request), {
        key: request.key,
        state: 'verified',
        message: '7',
      });
      item.exactMatches = 2;
      assert.equal((await invoke(request)).state, 'uncertain');
      item.exactMatches = 1;
      options.driver.count = () => 2;
      assert.equal((await invoke(request)).state, 'uncertain');
      await assert.rejects(invoke({ ...request, text: 'other' }), {
        reason: 'intent-conflict',
      });
    });
    assert.ok(trace.length > 0 && trace.every((m) => m === 'searchMessages'));
  });
  for (const operation of ['send', 'reply', 'edit']) {
    it(`web ${client} checks ${operation} identity and permission before submission`, async () => {
      const { request, options, session, run, trace } = fixture(client);
      options.operations = [operation];
      request.operation = operation;
      if (operation === 'send') {
        delete request.message;
      }
      const valid = { ...session };
      const invalid =
        operation === 'edit'
          ? [
              { editAuthor: '2' },
              { editableMessage: '8' },
              { editableMessage: undefined },
            ]
          : [
              { sendAs: '-101' },
              { sendAs: undefined },
              { canSendFree: false },
              { canSendFree: undefined },
            ];
      await run(async (invoke) => {
        for (const patch of invalid) {
          Object.assign(session, valid, patch);
          await assert.rejects(invoke(request), { reason: 'text-denied' });
        }
        Object.assign(session, valid);
        options.pacing.run = (_method, _params, _options, fn) => {
          Object.assign(session, invalid[0]);
          return fn();
        };
        await assert.rejects(invoke(request), { reason: 'text-denied' });
        assert.ok(!trace.includes('submit'));
      });
    });
  }
  it(`web ${client} requires server IDs for sends and never resubmits a pending item`, async () => {
    const { request, item, options, run, trace, session } = fixture(client);
    request.operation = 'send';
    delete request.message;
    options.operations = ['send'];
    await run(async (invoke) => {
      for (const message of ['7.0001', '4294967303', '0']) {
        item.message = message;
        assert.equal((await invoke(request)).state, 'uncertain');
      }
      item.message = '7';
      session.canSendFree = false;
      item.sender = '2';
      assert.equal((await invoke(request)).state, 'uncertain');
      item.sender = '1';
      item.replyTo = '6';
      assert.equal((await invoke(request)).state, 'uncertain');
      delete item.replyTo;
      assert.equal((await invoke(request)).message, '7');
      assert.equal(trace.filter((step) => step === 'submit').length, 1);
    });
  });
  it(`web ${client} reconciles a lost reply only with its original parent and a new ID`, async () => {
    const { request, item, options, trace, run } = fixture(client);
    request.operation = 'reply';
    options.operations = ['reply'];
    options.driver.submit = () => {
      trace.push('submit');
      throw new Error('connection lost');
    };
    const uncertain = async (invoke) =>
      assert.deepEqual(await invoke(request), {
        state: 'uncertain',
        key: request.key,
      });
    await run(uncertain);
    item.replyTo = request.message;
    item.replyPeer = request.peer;
    await run(uncertain);
    item.message = '8';
    for (const parent of [undefined, '6']) {
      item.replyTo = parent;
      await run(uncertain);
    }
    item.replyTo = '7';
    item.replyPeer = '-101';
    await run(uncertain);
    item.replyPeer = request.peer;
    item.pending = true;
    await run(uncertain);
    item.pending = false;
    const verified = async (invoke) =>
      assert.deepEqual(await invoke(request), {
        state: 'verified',
        key: request.key,
        message: '8',
        replyTo: '7',
      });
    await run(verified);
    item.replyTo = '6';
    await run(verified);
    assert.equal(trace.filter((step) => step === 'submit').length, 1);
    assert.equal(trace[0], 'sendMessage');
  });
  it(`web ${client} holds an unverified edit across restart and reconciles once`, async () => {
    const { request, item, trace, run } = fixture(client);
    item.pending = true;
    await run(async (invoke) =>
      assert.equal((await invoke(request)).state, 'uncertain')
    );
    item.pending = false;
    item.topic = '6';
    await run(async (invoke) =>
      assert.equal((await invoke(request)).state, 'uncertain')
    );
    item.topic = '5';
    await run(async (invoke) => {
      assert.equal((await invoke(request)).state, 'verified');
      await assert.rejects(invoke({ ...request, text: 'other' }), {
        reason: 'intent-conflict',
      });
    });
    assert.deepEqual(trace, [
      'editMessageText',
      'submit',
      'getMessages',
      'getMessages',
      'getMessages',
    ]);
  });
  it(`web ${client} rechecks identity after admission and rejects cached evidence`, async () => {
    const { request, options, session, item, trace, run } = fixture(client);
    options.driver.submit = () => {
      session.tabs = 2;
    };
    let reads = 0;
    options.driver.verify = () => {
      reads++;
      return item;
    };
    await run(async (invoke) => {
      assert.equal((await invoke(request)).state, 'uncertain');
      assert.equal(reads, 0);
      session.tabs = 1;
      item.source = 'cache';
      assert.equal((await invoke(request)).state, 'uncertain');
      item.source = 'server';
      assert.equal((await invoke(request)).state, 'verified');
      assert.equal((await invoke(request)).state, 'verified');
      assert.equal(reads, 2);
    });
    assert.equal(trace.filter((m) => m === 'getMessages').length, 3);
  });
  it(`web ${client} rejects drift during the final selector lookup`, async () => {
    for (const patch of [
      { account: '2' },
      { profile: 'other' },
      { peer: '-101' },
      { topic: '6' },
      { tabs: 2 },
      { online: false },
      { editAuthor: '2' },
      ...(client === 'k' ? [{ channel: false }] : []),
    ]) {
      const { request, options, session, trace, run } = fixture(client);
      let persisted = false;
      const transaction = options.store.transaction;
      options.store.transaction = (key, change) =>
        transaction(key, (state) => {
          const result = change(state);
          persisted = Boolean(state.fingerprint);
          return result;
        });
      options.driver.inspect = async () => ({ ...session });
      options.driver.count = async () => {
        if (persisted) {
          Object.assign(session, patch);
        }
        return 1;
      };
      await run(async (invoke) =>
        assert.equal((await invoke(request)).state, 'uncertain')
      );
      assert.deepEqual(trace, ['editMessageText']);
    }
  });
  it(`web ${client} binds the profile and build for the lifetime of the mount`, async () => {
    const { request, options, session, trace, run } = fixture(client);
    await run(async (invoke) => {
      for (const field of ['profile', 'build']) {
        const original = options[field];
        session[field] = options[field] = 'replacement';
        await assert.rejects(invoke(request), { reason: 'route-mismatch' });
        session[field] = options[field] = original;
      }
    });
    assert.deepEqual(trace, []);
  });
  it(`web ${client} refuses ambiguous and unauthorized targets`, async () => {
    const { request, options, session, trace, run } = fixture(client);
    await run(async (invoke) => {
      for (const patch of [
        { account: '2' },
        { write: false },
        { operation: 'delete' },
        { topic: '2' },
        { peer: '1' },
      ]) {
        await assert.rejects(invoke({ ...request, ...patch }));
      }
      for (const field of [
        'account',
        'profile',
        'tabs',
        'peer',
        'topic',
        'build',
        'online',
        'authorized',
      ]) {
        const prior = session[field];
        session[field] = undefined;
        await assert.rejects(invoke(request));
        session[field] = prior;
      }
      options.driver.count = () => 2;
      await assert.rejects(invoke(request), { reason: 'ambiguous-message' });
    });
    assert.deepEqual(trace, []);
  });
  it(`web ${client} never replays after a lost driver response`, async () => {
    const { request, options, trace, run } = fixture(client);
    options.driver.submit = () => {
      throw new Error('socket closed');
    };
    await run(async (invoke) =>
      assert.equal((await invoke(request)).state, 'uncertain')
    );
    await run(async (invoke) =>
      assert.equal((await invoke(request)).state, 'verified')
    );
    assert.deepEqual(trace, ['editMessageText', 'getMessages']);
  });
}
it('selects a Web K channel message by its local ID and checks server IDs', async () => {
  const { request, options, session, item, run } = fixture('k');
  let expected = '4294967303';
  options.driver.count = (_, selector) => {
    assert.equal(selector, `.bubble[data-mid="${expected}"]`);
    return 1;
  };
  await run(async (invoke) => {
    delete session.channel;
    await assert.rejects(invoke(request), { reason: 'unknown-peer-kind' });
    session.channel = true;
    await assert.rejects(invoke({ ...request, topic: '2147483648' }), {
      reason: 'invalid-target',
    });
    await assert.rejects(invoke({ ...request, message: '4294967303' }), {
      reason: 'invalid-message',
    });
    assert.equal((await invoke(request)).message, '7');
    session.channel = false;
    request.key = 'mismatch';
    await assert.rejects(invoke(request), { reason: 'wrong-target' });
    request.key = 'group';
    item.key = request.key;
    for (const row of [request, session, item]) {
      row.peer = '-100';
      delete row.topic;
    }
    expected = '7';
    assert.equal((await invoke(request)).message, '7');
  });
});
for (const event of ['crash', 'close', 'disconnected']) {
  it(`holds the submitted intent when the browser reports ${event}`, async () => {
    const { request, options, run, trace } = fixture('k');
    const page = Object.assign(new EventEmitter(), { isClosed: () => false });
    const browser = Object.assign(new EventEmitter(), {
      isConnected: () => true,
    });
    page.context = () => ({ browser: () => browser });
    options.page = page;
    options.driver.submit = () => {
      trace.push('submit');
      (event === 'disconnected' ? browser : page).emit(event);
    };
    let outcome;
    await run(async (invoke) => {
      outcome = invoke(request);
      await outcome;
    });
    assert.equal((await outcome).state, 'uncertain');
    assert.deepEqual(page.eventNames(), []);
    assert.deepEqual(browser.eventNames(), []);
    await run(async (invoke) =>
      assert.equal((await invoke(request)).state, 'verified')
    );
    assert.deepEqual(trace, ['editMessageText', 'submit', 'getMessages']);
    assert.deepEqual(page.eventNames(), []);
    assert.deepEqual(browser.eventNames(), []);
  });
}
it('accepts only versioned local bridge requests', async () => {
  const { request, run } = fixture('a');
  const body = (version) => [Buffer.from(JSON.stringify({ version, request }))];
  await run(async (invoke, signal) => {
    const input = (version) => ({
      async *[Symbol.asyncIterator]() {
        yield* body(version);
      },
    });
    await assert.rejects(serveWeb(invoke, signal, input(2)), {
      reason: 'bridge-version',
    });
    const conflicting = JSON.stringify({ version: 1, request }).replace(
      '"write":true',
      '"write":false,"write":true'
    );
    const stream = {
      async *[Symbol.asyncIterator]() {
        yield Buffer.from(conflicting);
      },
    };
    await assert.rejects(
      serveWeb(invoke, signal, stream, { write() {} }),
      /Duplicate/
    );
    let result;
    await serveWeb(invoke, signal, input(1), {
      write: (s) => {
        result = JSON.parse(s);
      },
    });
    assert.deepEqual(result, {
      version: 1,
      result: { state: 'verified', key: 'change', message: '7' },
    });
  });
});

for (const client of ['a', 'k']) {
  for (const operation of ['archive', 'unarchive']) {
    it(`web ${client} binds ${operation} to one dialog across lost responses`, async () => {
      const { options, session, item, trace, run } = fixture(client);
      const archived = operation === 'archive';
      const request = {
        account: '1',
        peer: '-1000000000123',
        client,
        operation,
        key: 'change',
        write: true,
      };
      options.operations = [operation];
      delete session.topic;
      delete item.topic;
      delete item.message;
      options.driver.count = () => assert.fail('dialog has no message target');
      await run(async (invoke) => {
        for (const patch of [
          { topic: '2' },
          { message: '3' },
          { text: 'x' },
          { write: false },
        ]) {
          await assert.rejects(invoke({ ...request, ...patch }));
        }
        session.exactDialogs = 2;
        await assert.rejects(invoke(request), { reason: 'ambiguous-dialog' });
        session.exactDialogs = 1;
        await assert.rejects(invoke(request), { reason: 'archive-denied' });
        session.canArchive = true;
        await assert.rejects(invoke(request), {
          reason: 'archive-state-unavailable',
        });
        item.archived = !archived;
        item.source = 'cache';
        await assert.rejects(invoke(request), {
          reason: 'archive-state-unavailable',
        });
        assert.deepEqual(trace, ['getPeerDialogs', 'getPeerDialogs']);
        item.source = 'server';
        options.driver.submit = () => {
          trace.push('submit');
          throw new Error('disconnected');
        };
        assert.equal((await invoke(request)).state, 'uncertain');
        assert.deepEqual(trace.slice(-3), [
          'getPeerDialogs',
          'editPeerFolders',
          'submit',
        ]);
      });
      session.canArchive = false;
      await run(async (invoke) => {
        for (const patch of [
          { archived: !archived },
          { archived, pending: true },
          { archived, peer: '-101' },
          { archived, topic: '2' },
          { archived, message: '3' },
          { archived, source: 'cache' },
        ]) {
          options.driver.verify = () => ({ ...item, ...patch });
          assert.equal((await invoke(request)).state, 'uncertain');
        }
        const expected = {
          state: 'verified',
          key: 'change',
          peer: '-1000000000123',
          archived,
        };
        options.driver.verify = (_, r) => ({ ...item, key: r.key, archived });
        assert.deepEqual(await invoke(request), expected);
        assert.deepEqual(await invoke(request), expected);
        session.canArchive = true;
        assert.deepEqual(await invoke({ ...request, key: 'same' }), {
          ...expected,
          key: 'same',
        });
      });
      assert.equal(trace.filter((x) => x === 'submit').length, 1);
    });
  }

  for (const operation of ['pin', 'unpin']) {
    it(`web ${client} requires permission and server state for ${operation} across restart`, async () => {
      const { request, session, options, item, trace, run } = fixture(client);
      const pinned = operation === 'pin';
      request.operation = operation;
      options.operations = [operation];
      await run(async (invoke) => {
        await assert.rejects(invoke(request), { reason: 'write-consent' });
        delete request.text;
        await assert.rejects(invoke({ ...request, write: false }), {
          reason: 'write-consent',
        });
        await assert.rejects(invoke(request), { reason: 'pin-denied' });
        session.canPin = true;
        if (pinned) {
          await assert.rejects(invoke(request), {
            reason: 'silent-pin-unavailable',
          });
          session.silentPin = true;
        }
        assert.deepEqual(trace, []);
      });
      item.sender = 'other-author';
      const uncertain = async (invoke) =>
        assert.equal((await invoke(request)).state, 'uncertain');
      await run((invoke) =>
        assert.rejects(invoke(request), { reason: 'pin-state-unavailable' })
      );
      item.pinned = !pinned;
      item.source = 'cache';
      await run((invoke) =>
        assert.rejects(invoke(request), { reason: 'pin-state-unavailable' })
      );
      assert(!trace.includes('submit'));
      item.source = 'server';
      const paced = options.pacing.run;
      options.pacing.run = (method, ...args) => {
        if (method === `${operation}ChatMessage`) {
          session.canPin = false;
        }
        return paced(method, ...args);
      };
      await run((invoke) =>
        assert.rejects(invoke(request), { reason: 'pin-denied' })
      );
      assert(!trace.includes('submit'));
      options.pacing.run = paced;
      session.canPin = true;
      await run(uncertain);
      item.pinned = pinned;
      session.canPin = false;
      item.message = '8';
      await run(uncertain);
      item.message = '7';
      item.peer = '-101';
      await run(uncertain);
      item.peer = request.peer;
      item.pending = true;
      await run(uncertain);
      item.pending = false;
      const verified = async (invoke) =>
        assert.deepEqual(await invoke(request), {
          key: request.key,
          state: 'verified',
          message: '7',
          pinned,
        });
      await run(verified);
      await run(verified);
      assert.equal(trace[0], 'getMessages');
      assert(trace.includes(`${operation}ChatMessage`));
      session.canPin = true;
      item.key = 'already';
      await run(async (invoke) => {
        const receipt = await invoke({ ...request, key: 'already' });
        assert.equal(receipt.state, 'verified');
        assert.equal(receipt.pinned, pinned);
      });
      assert.equal(trace.filter((s) => s === 'submit').length, 1);
    });
  }
  it(`web ${client} rechecks the operation allowlist at the point of submission`, async () => {
    const { request, options, run, trace } = fixture(client);
    const diagnostics = [];
    options.trace = (stage) => {
      diagnostics.push(stage);
      throw new Error('observer failure');
    };
    options.pacing.run = (_method, _params, _options, fn) => {
      options.operations = [];
      return fn();
    };
    await run(async (invoke) =>
      assert.rejects(invoke(request), { reason: 'unsupported-operation' })
    );
    assert.deepEqual(diagnostics, ['operation-denied']);
    assert.deepEqual(trace, []);
  });
}

for (const client of ['a', 'k']) {
  for (const operation of ['reaction', 'unreact']) {
    it(`web ${client} checks free ${operation} for the selected actor without replay`, async () => {
      const { request, options, item, trace, run, session } = fixture(client);
      const chosen = operation === 'reaction';
      request.operation = operation;
      options.operations = [operation];
      Object.assign(item, {
        sender: 'other',
        actor: request.account,
        reaction: request.text,
        chosen: !chosen,
      });
      await run(async (invoke) => {
        await assert.rejects(invoke({ ...request, write: false }), {
          reason: 'write-consent',
        });
        await assert.rejects(invoke(request), {
          reason: 'reaction-unavailable',
        });
        await assert.rejects(invoke({ ...request, text: '🙂'.repeat(17) }), {
          reason: 'invalid-reaction',
        });
        item.availableFree = true;
        item.actor = '2';
        await assert.rejects(invoke(request), {
          reason: 'reaction-unavailable',
        });
      });
      assert(!trace.includes('submit'));
      item.actor = request.account;
      const paced = options.pacing.run;
      for (const patch of [{ sendAs: '2' }, { freeReactions: [] }]) {
        options.pacing.run = (method, ...args) => {
          if (method === 'setMessageReaction') {
            Object.assign(session, patch);
          }
          return paced(method, ...args);
        };
        await run((invoke) =>
          assert.rejects(invoke(request), { reason: 'reaction-unavailable' })
        );
        Object.assign(session, { sendAs: '1', freeReactions: ['🙂', '👍'] });
      }
      options.pacing.run = paced;
      assert(!trace.includes('submit'));
      const uncertain = async (invoke) =>
        assert.equal((await invoke(request)).state, 'uncertain');
      await run(uncertain);
      item.chosen = chosen;
      session.freeReactions = [];
      for (const [field, bad] of [
        ['actor', '2'],
        ['message', '8'],
        ['topic', '8'],
        ['reaction', '👍'],
        ['pending', true],
        ['source', 'cache'],
      ]) {
        const saved = item[field];
        item[field] = bad;
        await run(uncertain);
        item[field] = saved;
      }
      const receipt = {
        key: request.key,
        state: 'verified',
        message: '7',
        reaction: request.text,
        chosen,
      };
      await run(async (invoke) => {
        assert.deepEqual(await invoke(request), receipt);
        await assert.rejects(invoke({ ...request, text: '👍' }), {
          reason: 'intent-conflict',
        });
        session.freeReactions = ['🙂'];
        item.key = 'already';
        assert.deepEqual(await invoke({ ...request, key: 'already' }), {
          ...receipt,
          key: 'already',
        });
      });
      assert.equal(trace.filter((step) => step === 'submit').length, 1);
      assert(trace.includes('setMessageReaction'));
    });
  }
}

it('rejects corrupt UTF-8 before calling a web driver', async () => {
  const { request } = fixture('a');
  const body = Buffer.from(JSON.stringify({ version: 1, request }));
  body[body.indexOf('🙂')] = 255;
  let invoked = false;
  await assert.rejects(
    serveWeb(
      () => {
        invoked = true;
      },
      new globalThis.AbortController().signal,
      {
        async *[Symbol.asyncIterator]() {
          yield body;
        },
      },
      { write: () => {} }
    ),
    TypeError
  );
  assert.equal(invoked, false);
});

for (const failure of ['oversize', 'cancel']) {
  it(`releases the web request reader on ${failure}`, async () => {
    const abort = new globalThis.AbortController();
    let closed = 0;
    const input = {
      [Symbol.asyncIterator]() {
        return {
          next() {
            if (failure === 'cancel') {
              abort.abort();
              return new Promise(() => {});
            }
            return Promise.resolve({ done: false, value: Buffer.alloc(65537) });
          },
          return() {
            closed++;
            return Promise.resolve({ done: true });
          },
        };
      },
    };
    await assert.rejects(
      serveWeb(() => assert.fail(), abort.signal, input),
      failure === 'cancel'
        ? { name: 'AbortError' }
        : { reason: 'request-too-large' }
    );
    assert.equal(closed, 1);
  });
}
