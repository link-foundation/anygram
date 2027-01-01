import { it } from 'test-anywhere';
import { RpcOperations } from '../src/operations.js';
import assert from 'node:assert/strict';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCommand } from '../src/cli/execute.js';
import { TlCodec } from '../src/tl.js';
import { Session } from '../src/session.js';

const session = new Session({ authKey: Buffer.alloc(256, 7) });
const agree = ['--write', '--confirm'];
const importArgs = ['auth', 'import', ...agree];
const input = (value) => ({
  async *[Symbol.asyncIterator]() {
    yield Buffer.from(value);
  },
});

async function setup(test) {
  const dir = await mkdtemp(join(tmpdir(), 'anygram-session-'));
  try {
    await chmod(dir, 0o700);
    await writeFile(
      join(dir, 'personal.lino'),
      'anygram\n  account personal\n  role user\n  backend native\n',
      { mode: 0o600 }
    );
    const env = {
      ANYGRAM_HOME: dir,
      ANYGRAM_PERSONAL_API_ID: '1',
      ANYGRAM_PERSONAL_API_HASH: 'fixture',
    };
    const run = (
      args,
      stdin,
      create = () => assert.fail('Unexpected client')
    ) => runCommand([...args, '--account', 'personal'], { env, stdin, create });
    const file = join(dir, 'personal.session');
    const output = join(dir, 'backup');
    const status = async () => (await run(['auth', 'status'])).value.configured;
    await test({ run, dir, file, output, status, env });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

it('imports a legacy session, exports privately once and removes only local state', () =>
  setup(async ({ run, dir, file, output, status }) => {
    assert.equal(await status(), false);
    const legacy = session.save('gramjs');
    assert.deepEqual((await run(importArgs, input(`${legacy}\n`))).value, {
      saved: true,
    });
    assert.equal(await status(), true);
    const backup = ['auth', 'export', ...agree, '--output', output];
    await run(backup);
    const saved = await readFile(file, 'utf8');
    assert.equal(await readFile(output, 'utf8'), saved);
    assert.equal(new Session(saved).save('gramjs'), legacy);
    if (process.platform !== 'win32') {
      for (const path of [file, output]) {
        assert.equal((await stat(path)).mode & 0o077, 0);
      }
    }
    await assert.rejects(run(importArgs, input(session.save())), {
      code: 'EEXIST',
    });
    await assert.rejects(run(backup), { code: 'EEXIST' });
    await run(['auth', 'logout', ...agree]);
    assert.equal(await status(), false);
    assert.deepEqual((await readdir(dir)).sort(), ['backup', 'personal.lino']);
  }));

it('rejects malformed, empty and keyless session files locally', () =>
  setup(async ({ status, file, run }) => {
    for (const value of [
      'malformed',
      '',
      new Session().save(),
      `${session.save()}!`,
    ]) {
      await writeFile(file, value, { mode: 0o600 });
      await assert.rejects(status(), TypeError);
      await assert.rejects(run(['whoami']), TypeError);
    }
    await assert.rejects(run(['auth', 'export', '--dry-run']), TypeError);
  }));

it('rejects non-files and unsafe POSIX sessions before any export or connection', () =>
  setup(async ({ file, output, run, status }) => {
    await mkdir(file, { mode: 0o700 });
    await assert.rejects(status(), TypeError);
    await rm(file, { recursive: true });
    if (process.platform === 'win32') {
      return;
    }
    await writeFile(file, session.save(), { mode: 0o600 });
    await chmod(file, 0o644);
    await assert.rejects(status(), TypeError);
    await rm(file);
    await writeFile(output, session.save(), { mode: 0o600 });
    await symlink(output, file);
    await assert.rejects(
      run(['auth', 'export', ...agree, '--output', `${file}.bak`]),
      TypeError
    );
    await assert.rejects(run(['whoami']), TypeError);
    await assert.rejects(
      run(['auth', 'login', '--write'], input('')),
      TypeError
    );
  }));

it('rejects corrupt and oversized imports and closes failed readers', () =>
  setup(async ({ run, dir }) => {
    let closed = 0;
    for (const bytes of [
      Buffer.alloc(8193),
      Buffer.concat([Buffer.from(session.save()), Buffer.from([255])]),
      Buffer.from(`${session.save()}!`),
    ]) {
      const stream = {
        async *[Symbol.asyncIterator]() {
          try {
            yield bytes;
          } finally {
            closed++;
          }
        },
      };
      await assert.rejects(run(importArgs, stream), TypeError);
    }
    assert.equal(closed, 3);
    assert.deepEqual(await readdir(dir), ['personal.lino']);
  }));

it('closes login readers after malformed input and after the last requested prompt', () =>
  setup(async ({ run }) => {
    for (const password of [
      '{}',
      '{"password":"private","password":"wrong"}',
      '{"password":"private',
      '{"password":"fixture"}',
    ]) {
      let closed = false;
      const stdin = {
        async *[Symbol.asyncIterator]() {
          try {
            yield `${password}\n`;
            yield 'unused';
          } finally {
            closed = true;
          }
        },
      };
      const create = () => ({
        withConnection: (_, { start }) => start.password(),
      });
      const result = run(['auth', 'login', '--write'], stdin, create);
      if (!password.includes('fixture')) {
        await assert.rejects(
          result,
          (error) =>
            error instanceof TypeError && !error.message.includes('private')
        );
      } else {
        assert.equal((await result).value, 'fixture');
      }
      assert.equal(closed, true);
    }
  }));

it('cancels a pending import and releases stdin without publishing a file', () =>
  setup(async ({ dir }) => {
    const controller = new globalThis.AbortController();
    let closed = false;
    const stdin = {
      [Symbol.asyncIterator]() {
        return this;
      },
      next() {
        controller.abort();
        return new Promise(() => {});
      },
      return() {
        closed = true;
        return { done: true };
      },
    };
    await assert.rejects(
      runCommand([...importArgs, '--account', 'personal'], {
        env: { ANYGRAM_HOME: dir },
        signal: controller.signal,
        stdin,
      }),
      { name: 'AbortError' }
    );
    assert.equal(closed, true);
    assert.deepEqual(await readdir(dir), ['personal.lino']);
  }));

it('checks native user identity before saving a login or using a session', () =>
  setup(async ({ dir, file, run, status }) => {
    const codec = new TlCodec();
    const user = codec.decode(
      codec.encode({ _: 'user', id: 9007199254740993n, self: true })
    );
    await writeFile(
      join(dir, 'personal.lino'),
      `anygram\n  account personal\n  role user\n  backend native\n  identity ${user.id}\n`
    );
    const sends = [];
    const create =
      (me) =>
      ({ sessionStore }) => ({
        async withConnection(task, { start }) {
          if (start) {
            await sessionStore.save(session.save());
          }
          return task({
            getMe: async () => me,
            getInputEntity: async (peer) => ({
              ...peer,
              _: 'inputPeerUser',
              access_hash: 2n,
            }),
            sendMessage() {
              sends.push('send');
              return { _: 'updateShortSentMessage', id: 8, out: true };
            },
            getMessages: async () => [
              {
                _: 'message',
                id: 8,
                peer_id: { _: 'peerUser', user_id: 1n },
                message: 'test',
                out: true,
              },
            ],
          });
        },
      });
    const login = (me) =>
      run(['auth', 'login', '--write'], input(''), create(me));
    const wrong = { ...user, id: user.id - 1n };
    await assert.rejects(login(wrong), { type: 'ACCOUNT_MISMATCH' });
    assert.equal(await status(), false);
    assert.deepEqual((await login(user)).value, user);
    assert.equal(await readFile(file, 'utf8'), session.save());
    const send = (me) =>
      run(
        ['send', '--write', '--chat', '1', '--text', 'test'],
        undefined,
        create(me)
      );
    for (const me of [
      wrong,
      { ...user, bot: true },
      { ...user, self: false },
      { ...user, deleted: true },
      { ...user, _: 'userEmpty' },
      { ...user, id: Number(user.id) },
      null,
    ]) {
      await assert.rejects(send(me), { type: 'ACCOUNT_MISMATCH' });
    }
    await send(user);
    assert.deepEqual(sends, ['send']);
  }));

it('keeps journal and limits inspection offline with a configured session', () =>
  setup(async ({ run }) => {
    await run(importArgs, input(session.save()));
    const local = { health: () => ({ local: true }) };
    for (const command of ['limits', 'journal']) {
      const result = await run([command], undefined, () => ({
        pacing: local,
        recovery: local,
      }));
      assert.deepEqual(result.value, { local: true });
    }
  }));

const signedIn = { _: 'user', id: 1n, self: true, bot: false, deleted: false };
const target = { _: 'inputPeerUser', user_id: 9n, access_hash: 10n };
const original = {
  _: 'message',
  id: 7,
  peer_id: { _: 'peerUser', user_id: 9n },
};
const affected = { _: 'messages.affectedMessages', pts: 20, pts_count: 1 };
const deletion = (chat) => [
  'delete',
  ...agree,
  '--chat',
  chat,
  '--message',
  '7',
];
const nativeUser = (methods) => () => ({
  withConnection: (task) => task({ getMe: async () => signedIn, ...methods }),
});

it('checks a reassigned public name before selecting the history peer', () =>
  setup(async ({ run }) => {
    await run(importArgs, input(session.save()));
    const calls = [];
    const channel = {
      _: 'channel',
      id: 9n,
      username: 'target',
      access_hash: 11n,
    };
    const peer = { _: 'peerChannel', channel_id: channel.id };
    let chats = [];
    const rpc = new RpcOperations(async ({ method, params }) => {
      calls.push(method);
      if (method === 'contacts.resolveUsername') {
        assert.equal(params.username, 'target');
        return { _: 'contacts.resolvedPeer', peer, users: [], chats };
      }
      assert.equal(method, 'messages.getHistory');
      assert.deepEqual(params.peer, {
        _: 'inputPeerChannel',
        channel_id: 9n,
        access_hash: 11n,
      });
      return { _: 'messages.messages', messages: [], users: [], chats };
    });
    rpc.getMe = async () => signedIn;
    rpc.remember([{ _: 'user', id: 9n, username: 'target', access_hash: 10n }]);
    const history = () =>
      run(['history', '--chat', '@target'], undefined, () => ({
        withConnection: (task) => task(rpc),
      }));
    await assert.rejects(history(), { type: 'MESSAGE_MISMATCH' });
    chats = [channel];
    await history();
    assert.deepEqual(calls, [
      'contacts.resolveUsername',
      'contacts.resolveUsername',
      'messages.getHistory',
    ]);
  }));

it('checks resolved user lookup IDs, kinds and active names before output', () =>
  setup(async ({ run }) => {
    await run(importArgs, input(session.save()));
    const user = { _: 'user', id: 9n, username: 'Target' };
    const alias = { _: 'username', active: true, username: 'other' };
    const lookup = async (chat, result) =>
      (
        await run(
          ['lookup', '--chat', chat],
          undefined,
          nativeUser({
            getInputEntity: async () => target,
            getEntity: async (input) => {
              assert.deepEqual(input, target);
              return result;
            },
          })
        )
      ).value;
    assert.deepEqual(await lookup('9', user), user);
    assert.deepEqual(await lookup('@TARGET', user), user);
    const named = { ...user, usernames: [alias] };
    assert.deepEqual(await lookup('@Other', named), named);
    for (const [chat, entity] of [
      ['9', { ...user, id: 8n }],
      ['9', { ...user, _: 'channel' }],
      ['9', { ...user, _: 'userEmpty' }],
      ['9', { ...user, deleted: true }],
      ['9', { ...user, className: 'Channel' }],
      ['9', { ...user, userId: 10n }],
      ['9', { _: 'user', user_id: 9n }],
      ['@Other', user],
      ['@Other', { ...user, usernames: [{ ...alias, active: false }] }],
    ]) {
      await assert.rejects(lookup(chat, entity), { type: 'MESSAGE_MISMATCH' });
    }
  }));

it('checks the exact message and peer before native account writes', () =>
  setup(async ({ run }) => {
    await run(importArgs, input(session.save()));
    let writes = 0;
    const mutate = () => {
      writes++;
      return affected;
    };
    for (const command of ['delete', 'reply', 'edit']) {
      const args = deletion('@target');
      args[0] = command;
      if (command !== 'delete') {
        args.push('--text', 'updated');
      }
      for (const rows of [
        [],
        [original, original],
        [{ ...original, id: 8 }],
        [{ ...original, _: 'messageEmpty' }],
        [{ ...original, peer_id: { _: 'peerUser', user_id: 10n } }],
        [{ ...original, peer_id: { _: 'peerChat', chat_id: 9n } }],
        [{ ...original, peer_id: 9n }],
        [{ ...original, peer_id: { _: 'peerUser', user_id: 9n, userId: 10n } }],
        [{ ...original, peer_id: { _: 'peerUser', id: 9n } }],
      ]) {
        await assert.rejects(
          run(
            args,
            undefined,
            nativeUser({
              getInputEntity: async () => target,
              getMessages: async () => rows,
              sendMessage: mutate,
              deleteMessages: mutate,
              editMessage: mutate,
            })
          ),
          { type: 'MESSAGE_MISMATCH' }
        );
      }
    }
    assert.equal(writes, 0);
  }));

it('resolves a signed dialog ID once and checks deletion acknowledgement', () =>
  setup(async ({ run }) => {
    await run(importArgs, input(session.save()));
    for (const [chat, peer, inputPeer] of [
      ['1', { _: 'peerUser', user_id: 1n }, { _: 'inputPeerSelf' }],
      [
        '-1007',
        { _: 'peerChat', chat_id: 1007n },
        { _: 'inputPeerChat', chat_id: 1007n },
      ],
      ['9', original.peer_id, target],
      [
        '-1000000000009',
        { _: 'peerChannel', channel_id: 9n },
        { _: 'inputPeerChannel', channel_id: 9n, access_hash: 20n },
      ],
    ]) {
      const calls = [];
      const create = nativeUser({
        async getInputEntity(expected) {
          assert.deepEqual(expected, peer);
          throw Object.assign(new Error('No cache'), {
            type: 'PEER_NOT_FOUND',
          });
        },
        async *iterDialogs({ limit, maxPages }) {
          assert.equal(limit, 10000);
          assert.equal(maxPages, 100);
          yield { inputPeer: { _: 'inputPeerChat', chat_id: 9n } };
          yield { inputPeer };
        },
        async getMessages(input, { ids }) {
          assert.deepEqual(input, inputPeer);
          calls.push(['read', ids]);
          return [{ ...original, peer_id: peer }];
        },
        async deleteMessages(input, ids) {
          assert.deepEqual(input, inputPeer);
          calls.push(['delete', ids]);
          return affected;
        },
      });
      assert.deepEqual(
        (await run(deletion(chat), undefined, create)).value,
        affected
      );
      assert.deepEqual(calls, [
        ['read', [7]],
        ['delete', [7]],
      ]);
    }
    for (const chat of [
      '-1000000000000',
      '-1997852516353',
      '-2002147483648',
      '-4000000000001',
    ]) {
      await assert.rejects(
        run(deletion(chat), undefined, nativeUser({})),
        RangeError
      );
    }
    for (const result of [false, {}, { ...affected, pts_count: 0 }]) {
      await assert.rejects(
        run(
          deletion('@target'),
          undefined,
          nativeUser({
            getInputEntity: async () => target,
            getMessages: async () => [original],
            deleteMessages: async () => result,
          })
        ),
        { type: 'MESSAGE_MISMATCH' }
      );
    }
  }));

it('accepts only a correlated, matching user write without replay', () =>
  setup(async ({ run }) => {
    await run(importArgs, input(session.save()));
    const sent = { ...original, id: 8, out: true, message: 'test' };
    const reply = { _: 'messageReplyHeader', reply_to_msg_id: 7 };
    const document = {
      _: 'messageMediaDocument',
      document: { _: 'document', id: 11n },
    };
    const mapping = (randomId) => ({
      _: 'updateMessageID',
      id: 8,
      random_id: randomId,
    });
    const updated = (message) => ({ _: 'updateNewMessage', message });
    const edited = (message) => ({ _: 'updateEditMessage', message });
    const short = { _: 'updateShortSentMessage', id: 8, out: true };
    const updates = (...items) => ({ _: 'updates', updates: items });
    const edit = { ...sent, id: 7 };
    const cases = [
      ['send', true, (id) => updates(mapping(id), updated(sent))],
      ['send', true, () => short, sent],
      ['send', false, () => short, { ...sent, out: false }],
      [
        'send',
        false,
        () => short,
        { ...sent, peer_id: { _: 'peerChannel', channel_id: 9n } },
      ],
      ['send', false, (id) => updates(mapping(id + 1n), updated(sent))],
      ['send', false, (id) => updates(mapping(id), mapping(id), updated(sent))],
      [
        'send',
        false,
        (id) => updates(mapping(id), updated({ ...sent, message: 'other' })),
      ],
      ['send', false, () => ({ ...short, out: false }), sent],
      [
        'reply',
        true,
        (id) => updates(mapping(id), updated({ ...sent, reply_to: reply })),
      ],
      ['reply', false, (id) => updates(mapping(id), updated(sent))],
      [
        'reply',
        false,
        () => short,
        { ...sent, reply_to: { ...reply, reply_to_msg_id: 6 } },
      ],
      [
        'reply',
        false,
        () => short,
        {
          ...sent,
          reply_to: {
            ...reply,
            reply_to_peer_id: { _: 'peerChat', chat_id: 9n },
          },
        },
      ],
      ['edit', true, () => updates(edited(edit))],
      ['edit', false, () => updates(edited(sent))],
      ['edit', false, () => updates(edited({ ...edit, message: 'other' }))],
      ['upload', true, () => short, { ...sent, message: '', media: document }],
      ['upload', false, () => short, sent],
    ];
    for (const [command, accept, receipt, after] of cases) {
      let writes = 0;
      const submit = (peer, { randomId }) => {
        assert.deepEqual(peer, target);
        writes++;
        return receipt(randomId);
      };
      const create = nativeUser({
        getInputEntity: async () => target,
        getMessages: async (peer, { ids }) => {
          assert.deepEqual(peer, target);
          return [ids[0] === 7 ? original : after];
        },
        sendMessage: (peer, text, options) => submit(peer, options),
        sendFile: submit,
        editMessage: submit,
      });
      const args = [
        command,
        '--write',
        '--chat',
        '@target',
        ...(command === 'upload'
          ? ['--file', 'example.txt']
          : ['--text', 'test']),
      ];
      if (['reply', 'edit'].includes(command)) {
        args.push('--message', '7');
      }
      const attempt = run(args, undefined, create);
      if (accept) {
        await attempt;
      } else {
        await assert.rejects(attempt, { type: 'MESSAGE_MISMATCH' });
      }
      assert.equal(writes, 1);
    }
  }));

it('correlates a native reply through the actual MTProto request builder', () =>
  setup(async ({ run }) => {
    await run(importArgs, input(session.save()));
    const peer = { _: 'peerChat', chat_id: 1007n };
    const requests = [];
    const rpc = new RpcOperations(async ({ method, params }) => {
      requests.push(method);
      if (method === 'messages.getMessages') {
        assert.deepEqual(params.id, [{ _: 'inputMessageID', id: 7 }]);
        return {
          _: 'messages.messages',
          messages: [{ ...original, peer_id: peer }],
        };
      }
      assert.equal(method, 'messages.sendMessage');
      assert.deepEqual(params.peer, { _: 'inputPeerChat', chat_id: 1007n });
      assert.equal(params.reply_to.reply_to_msg_id, 7);
      assert.equal(typeof params.random_id, 'bigint');
      return {
        _: 'updates',
        updates: [
          { _: 'updateMessageID', id: 8, random_id: params.random_id },
          {
            _: 'updateNewMessage',
            message: {
              _: 'message',
              out: true,
              id: 8,
              peer_id: peer,
              message: params.message,
              reply_to: { _: 'messageReplyHeader', reply_to_msg_id: 7 },
            },
          },
        ],
      };
    });
    rpc.getMe = async () => signedIn;
    await run(
      [
        'reply',
        '--chat',
        '-1007',
        '--message',
        '7',
        '--text',
        'hello',
        '--write',
      ],
      undefined,
      () => ({ withConnection: (task) => task(rpc) })
    );
    assert.deepEqual(requests, [
      'messages.getMessages',
      'messages.sendMessage',
    ]);
  }));

it('downloads authorized user message media privately after an exact peer check', () =>
  setup(async ({ run, dir, output }) => {
    await run(importArgs, input(session.save()));
    const args = [
      'download',
      '--write',
      '--output',
      output,
      '--chat',
      '@target',
      '--message',
      '7',
    ];
    for (const invalid of [
      args.slice(0, -2),
      [...args, '--file', 'id'],
      [...args.slice(0, 4), '--file', 'id'],
      args.filter((arg) => arg !== '--write'),
    ]) {
      await assert.rejects(run(invalid), TypeError);
    }
    const document = {
      _: 'document',
      id: 12n,
      size: 3n,
      dc_id: 2,
      file_reference: Buffer.of(1),
    };
    const row = { ...original, media: { _: 'messageMediaDocument', document } };
    let current;
    let started = 0;
    const create = nativeUser({
      getInputEntity: async () => target,
      getMessages: async (chat, { ids }) => {
        assert.deepEqual(chat, target);
        assert.deepEqual(ids, [7]);
        return [current];
      },
      async *iterDownload(file, { maxBytes, refreshFileReference }) {
        started++;
        assert.equal(maxBytes, 16 * 1024 * 1024);
        assert.deepEqual(file, document);
        yield Uint8Array.of(1);
        current = {
          ...row,
          media: {
            ...row.media,
            document: { ...document, file_reference: Buffer.of(2) },
          },
        };
        if (started === 1) {
          current.noforwards = true;
        }
        const fresh = await refreshFileReference();
        assert.deepEqual(fresh.file_reference, Buffer.of(2));
        yield Uint8Array.of(2, 3);
      },
    });
    const save = () => run(args, undefined, create);
    for (current of [
      original,
      { ...row, peer_id: { _: 'peerChat', chat_id: 9n } },
      { ...row, noforwards: true },
      { ...row, ttl_period: 5 },
      { ...row, media: { ...row.media, ttl_seconds: 5 } },
    ]) {
      await assert.rejects(save(), { type: 'MESSAGE_MISMATCH' });
    }
    assert.equal(started, 0);
    current = row;
    await assert.rejects(save(), { type: 'MESSAGE_MISMATCH' });
    assert.deepEqual((await readdir(dir)).sort(), [
      'personal.lino',
      'personal.session',
    ]);
    current = row;
    assert.deepEqual((await save()).value, { bytes: 3 });
    assert.deepEqual([...(await readFile(output))], [1, 2, 3]);
    if (process.platform !== 'win32') {
      assert.equal((await stat(output)).mode & 0o077, 0);
    }
    current = row;
    await assert.rejects(save(), { code: 'EEXIST' });
  }));

it('keeps the original session and refuses actions when the provider reports expired authorization', () =>
  setup(async ({ run, file }) => {
    await run(importArgs, input(session.save()));
    const before = await readFile(file, 'utf8');
    for (const type of [
      'SESSION_EXPIRED',
      'SESSION_REVOKED',
      'AUTH_KEY_UNREGISTERED',
    ]) {
      let calls = 0;
      const create = ({ sessionStore }) => ({
        async withConnection(action) {
          await sessionStore.save('unverified');
          return action({
            getMe() {
              calls++;
              throw Object.assign(new Error('private'), { code: 401, type });
            },
            getInputEntity: () => assert.fail('expired session used'),
          });
        },
      });
      await assert.rejects(run(deletion('@target'), undefined, create), {
        code: 401,
        type,
      });
      assert.equal(calls, 1);
      assert.equal(await readFile(file, 'utf8'), before);
    }
  }));

it('verifies the requested photo variant and its full byte count over MTProto', () =>
  setup(async ({ run, output }) => {
    await run(importArgs, input(session.save()));
    let length = 2;
    const rpc = new RpcOperations(async ({ method, params }) => {
      if (method === 'messages.getMessages') {
        const photo = {
          _: 'photo',
          id: 12n,
          dc_id: 2,
          access_hash: 13n,
          file_reference: Buffer.of(1),
          sizes: [
            { _: 'photoSizeProgressive', type: 'x', sizes: [1, 3] },
            { _: 'photoStrippedSize', type: 'i', bytes: Buffer.of(1) },
          ],
        };
        return {
          _: 'messages.messages',
          messages: [
            {
              ...original,
              peer_id: { _: 'peerChat', chat_id: 1007n },
              media: { _: 'messageMediaPhoto', photo },
            },
          ],
        };
      }
      assert.equal(method, 'upload.getFile');
      assert.equal(params.location._, 'inputPhotoFileLocation');
      assert.equal(params.location.id, 12n);
      assert.equal(params.location.thumb_size, 'x');
      return { _: 'upload.file', bytes: new Uint8Array(length) };
    });
    rpc.getMe = async () => signedIn;
    const save = () =>
      run(
        [
          'download',
          '--chat',
          '-1007',
          '--message',
          '7',
          '--write',
          '--output',
          output,
        ],
        undefined,
        () => ({ withConnection: (task) => task(rpc) })
      );
    await assert.rejects(save(), { type: 'TRUNCATED_FILE' });
    length = 3;
    assert.deepEqual((await save()).value, { bytes: 3 });
  }));

it('rejects another peer in a native history response before printing it', () =>
  setup(async ({ run }) => {
    await run(importArgs, input(session.save()));
    const history = (rows) =>
      run(
        ['history', '--chat', '@target'],
        undefined,
        nativeUser({
          getInputEntity: async () => target,
          getMessages: async () => rows,
        })
      );
    assert.deepEqual((await history([original])).value, [original]);
    await assert.rejects(
      history([
        original,
        { ...original, id: 6, peer_id: { _: 'peerChat', chat_id: 9n } },
      ]),
      { type: 'MESSAGE_MISMATCH' }
    );
  }));

it('streams history and dialogs inside the authorized connection with backpressure and cleanup', () =>
  setup(async ({ run, env }) => {
    await run(importArgs, input(session.save()));
    for (const command of ['history', 'dialogs']) {
      const events = [];
      const args = [
        command,
        '--stream',
        '--account',
        'personal',
        '--limit',
        '2',
      ];
      if (command === 'history') {
        args.push('--chat', '@target');
      }
      async function* rows(options) {
        assert.equal(options.limit, 2);
        try {
          for (let id = 7; id > 4; id--) {
            events.push(id);
            yield { ...original, id };
          }
        } finally {
          events.push('closed');
        }
      }
      const create = () => ({
        async withConnection(task) {
          try {
            return await task({
              getMe: () => signedIn,
              getInputEntity: () => target,
              iterMessages: (peer, options) => {
                assert.equal(peer, target);
                return rows(options);
              },
              iterDialogs: rows,
            });
          } finally {
            events.push('disconnected');
          }
        },
      });
      await runCommand(args, {
        env,
        create,
        emit: async () => {
          await Promise.resolve();
          events.push('written');
        },
      });
      assert.deepEqual(events.splice(0), [
        7,
        'written',
        6,
        'written',
        'closed',
        'disconnected',
      ]);
      await assert.rejects(
        runCommand(args, {
          env,
          create,
          emit: async () => {
            throw new Error('closed');
          },
        }),
        /closed/
      );
      assert.deepEqual(events, [7, 'closed', 'disconnected']);
    }
  }));

it('binds native replies and edits to the original forum topic and sender', () =>
  setup(async ({ run }) => {
    await run(importArgs, input(session.save()));
    const peer = { _: 'peerChannel', channel_id: 9n };
    const header = {
      _: 'messageReplyHeader',
      forum_topic: true,
      reply_to_msg_id: 3,
    };
    const source = {
      ...original,
      peer_id: peer,
      reply_to: header,
      from_id: { _: 'peerUser', user_id: 1n },
    };
    const sent = {
      ...source,
      id: 8,
      message: 'answer',
      out: true,
      reply_to: { ...header, reply_to_msg_id: 7, reply_to_top_id: 3 },
    };
    const edit = { ...source, message: 'answer', out: true };
    const writes = [];
    const attempt = (command, result, before = source) =>
      run(
        [
          command,
          '--write',
          '--chat',
          '-1000000000009',
          '--message',
          '7',
          '--text',
          'answer',
        ],
        undefined,
        nativeUser({
          getInputEntity: async () => ({
            _: 'inputPeerChannel',
            channel_id: 9n,
            access_hash: 11n,
          }),
          getMessages: async (_, { ids }) => [ids[0] === 7 ? before : result],
          sendMessage: async (_, text, { replyTo }) => {
            writes.push(replyTo);
            return { _: 'updateShortSentMessage', id: 8, out: true };
          },
          editMessage: async () => {
            writes.push('edit');
            return {
              _: 'updateShort',
              update: { _: 'updateEditChannelMessage', message: result },
            };
          },
        })
      );
    await attempt('reply', sent);
    assert.deepEqual(writes[0], {
      _: 'inputReplyToMessage',
      reply_to_msg_id: 7,
      top_msg_id: 3,
    });
    await attempt('edit', edit);
    for (const [command, row] of [
      ['reply', sent],
      ['edit', edit],
    ]) {
      for (const patch of [
        { reply_to: { ...row.reply_to, reply_to_top_id: 4 } },
        { reply_to: { ...row.reply_to, forum_topic: false } },
        { from_id: { _: 'peerChannel', channel_id: 1n } },
        { from_id: { _: 'peerUser', user_id: 2n } },
      ]) {
        await assert.rejects(attempt(command, { ...row, ...patch }), {
          type: 'MESSAGE_MISMATCH',
        });
      }
    }
    await assert.rejects(
      attempt('reply', sent, {
        ...source,
        reply_to: { ...header, reply_to_top_id: 0 },
      })
    );
    assert.equal(writes.length, 10);
  }));
