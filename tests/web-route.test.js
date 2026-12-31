import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { mountTelegramWeb, serveWeb } from '../src/web.js';

const fixture = (client) => {
  const request = {
    account: '1',
    key: 'change',
    peer: '-100',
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
    peer: '-100',
    topic: '5',
    tabs: 1,
    authorized: true,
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
    const close = mountTelegramWeb(options, task);
    assert.ok(trigger.condition({ url }));
    assert.ok(!trigger.condition({ url: 'https://example.org/a/' }));
    try {
      await trigger.action({ abortSignal: abort.signal });
    } finally {
      await close();
      assert.equal(trigger, undefined);
    }
  }
  return { request, options, session, item, trace, run };
};
for (const client of ['a', 'k']) {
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
