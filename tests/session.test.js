import { describe, it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Session } from '../src/session.js';
import { StringSession } from 'telegram/sessions/index.js';

describe('portable account sessions', () => {
  it('round trips exact salt and auth keys without exposing secrets to JSON', () => {
    const authKey = randomBytes(256);
    const original = new Session({
      dc: 4,
      authKey,
      salt: -9223372036854775808n,
      timeOffset: 12,
      test: false,
    });
    const restored = new Session(original.save()).options();
    assert.deepEqual(restored.authKey, authKey);
    assert.equal(restored.salt, -9223372036854775808n);
    assert.equal(restored.dc, 4);
    assert.equal(JSON.stringify(original), '"[Anygram session]"');
  });
  it('imports actual GramJS string sessions independently', async () => {
    const source = new StringSession('');
    source.setDC(2, '149.154.167.51', 443);
    const { AuthKey } = await import('telegram/crypto/AuthKey.js');
    const key = new AuthKey();
    await key.setKey(randomBytes(256));
    source.authKey = key;
    const session = new Session(source.save());
    assert.equal(session.options().dc, 2);
    assert.equal(session.options().serverAddress, source.serverAddress);
    assert.equal(session.options().port, source.port);
    assert.equal(session.save('gramjs'), source.save());
    assert.deepEqual(session.options().authKey, key.getKey());
  });
  it('rejects malformed, oversized and incompatible sessions', () => {
    assert.throws(() => new Session('not a session'), /session/i);
    assert.throws(
      () => new Session({ dc: 6, authKey: randomBytes(256) }),
      /center/i
    );
    assert.throws(
      () => new Session({ dc: 2, authKey: new Uint8Array(2) }),
      /key/i
    );
  });
  it('exports portable keys to the real GramJS session format and preserves imported endpoints', async () => {
    const original = new Session({ dc: 5, authKey: randomBytes(256) });
    const legacy = new StringSession(original.save('gramjs'));
    await legacy.load();
    assert.equal(legacy.dcId, 5);
    assert.equal(legacy.serverAddress, '149.154.171.5');
    assert.deepEqual(legacy.authKey.getKey(), original.options().authKey);
    legacy.setDC(5, '2001:0b28:f23f:f005::a', 443);
    const roundtrip = new StringSession(
      new Session(legacy.save()).save('gramjs')
    );
    assert.equal(roundtrip.serverAddress, legacy.serverAddress);
    assert.equal(roundtrip.port, 443);
    assert.throws(() => original.save('unknown'), /format/i);
  });
});

it('reads raw Telethon addresses even when their payload length also fits a GramJS endpoint', () => {
  for (const [hex, address] of [
    ['c0000201', '192.0.2.1'],
    ['20010db8000000000000000000000001', '2001:db8:0:0:0:0:0:1'],
    ['000e0000000000000000000000000001', 'e:0:0:0:0:0:0:1'],
  ]) {
    const key = Buffer.alloc(256, 0xfb);
    const value = Buffer.concat([Buffer.from(`02${hex}01bb`, 'hex'), key]);
    const decoded = new Session(`1${value.toString('base64url')}`).options();
    assert.equal(decoded.serverAddress, address);
    assert.equal(decoded.port, 443);
    assert.deepEqual(decoded.authKey, key);
  }
});
it('rejects damaged base64 in portable, nested and legacy sessions without echoing the value', () => {
  const original = new Session({ authKey: Buffer.alloc(256, 7) });
  const data = JSON.parse(
    Buffer.from(original.save().slice(10), 'base64url').toString()
  );
  data.authKey += '!';
  for (const value of [
    `anygram:1:${Buffer.from('{"dc":1,"dc":2}').toString('base64url')}`,
    `${original.save()}!`,
    `${original.save('gramjs')}!`,
    `anygram:1:${Buffer.from(JSON.stringify(data)).toString('base64url')}`,
  ]) {
    assert.throws(() => new Session(value), /Invalid session encoding/);
  }
});
