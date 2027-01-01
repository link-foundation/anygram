// Feed follow's original extractor into both the CLI and the SDK. Only
// existing fixture memberships are visible. Joining a destination is a failure.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { runFollowCli } from '../examples/follow-cli.mjs';
import { parseTelegramLink } from '../src/index.js';

const url =
  'https://raw.githubusercontent.com/konard/follow/6084e7bc5936d03faf371960605bfb3b879713ee/telegram-links.lib.mjs';
const response = await globalThis.fetch(url);
assert.equal(response.status, 200);
const bytes = Buffer.from(await response.arrayBuffer());
assert.equal(
  createHash('sha256').update(bytes).digest('hex'),
  '24208c453b8d2ff587b983fefe6852a804e10b2b126e0367a25106a207b1fea6'
);
const { extractTelegramLinks } = await import(
  `data:text/javascript;base64,${bytes.toString('base64')}`
);
const existing = ['somechannel', 'user', 'joinchatters'].map((username, i) => ({
  _: 'channel',
  id: 123n + BigInt(i),
  username,
}));
const checked = [];
const client = {
  async *iterDialogs() {
    for (const entity of existing) {
      yield { entity, dialog: {} };
    }
  },
  checkChatInvite(hash) {
    checked.push(hash);
    return { _: 'chatInviteAlready', chat: existing[0] };
  },
  joinChat() {
    assert.fail('A repeated membership must not cause a join');
  },
};
for (const [input, types] of [
  ['https://t.me/joinchat/AbC_123-xyz', ['invite']],
  ['see https://telegram.me/joinchat/AbC_123-xyz now', ['invite']],
  ['https://t.me/joinchat', []],
  [
    'https://t.me/+AbC_1 t.me/somechannel https://t.me/c/123/45 @user',
    ['invite', 'public', 'privateMessage', 'public'],
  ],
  ['t.me/joinchatters', ['public']],
]) {
  const links = extractTelegramLinks(input);
  assert.deepEqual(
    links.map((link) => parseTelegramLink(link).type),
    types
  );
  if (!links.length) {
    assert.throws(() => parseTelegramLink(input));
    continue;
  }
  let json;
  const { exitCode, result } = await runFollowCli(
    ['--delay', '0', '--json', ...links],
    {
      createAccount: () => ({ run: (task) => task(client) }),
      write: (text) => {
        json = JSON.parse(text);
      },
    }
  );
  assert.equal(exitCode, 0);
  assert.deepEqual(json, result);
  assert.deepEqual(
    result.outcomes.map((item) => item.link),
    links
  );
  assert.ok(result.outcomes.every((item) => item.status === 'alreadyMember'));
}
assert.deepEqual(checked, ['AbC_123-xyz', 'AbC_123-xyz', 'AbC_1']);
