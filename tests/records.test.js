import { URL } from 'node:url';
import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { encodeCompact } from 'lino-objects-codec';
import { encodeRecord, decodeRecord } from '../src/records.js';
import { InputFile } from '../src/input-file.js';
import { render } from '../src/cli/execute.js';
import { pack } from '../src/journal.js';

for (const format of ['lino', 'json']) {
  it(`preserves identity, scalar tags and actual cycles in CLI ${format}`, async () => {
    const path = format === 'lino' ? 'record.lino' : 'record.jsonl';
    const raw = (
      await readFile(new URL(`../contracts/${path}`, import.meta.url), 'utf8')
    ).trimEnd();
    const graph = decodeRecord(raw, format);
    assert.equal(graph, graph.self);
    assert.equal(graph.a, graph.b);
    assert.equal(graph.a, graph.items[0]);
    assert.deepEqual(graph.items.slice(1), ['obj_0', '', ['ref', 'obj_1']]);
    assert.deepEqual(graph.a, {
      id: -1001234567890n,
      opaque: 9007199254740993n,
      bytes: Buffer.from([0, 255]),
      flag: false,
      empty: null,
      optional: undefined,
      text: '🙂 "quote"\n',
      offset: 2,
      fraction: 1.5,
    });
    assert.equal(render({ value: graph, format }), raw);
    const list = [graph];
    list.push(list);
    graph.list = list;
    const copy = decodeRecord(render({ value: graph, format }), format);
    assert.equal(copy.list[0], copy);
    assert.equal(copy.list[1], copy.list);
  });
  it(`keeps ordinary ${format} records byte compatible and upload bytes reusable`, () => {
    const value = {
      chat: -1001234567890n,
      list: ['bytes', false, null],
      bytes: Buffer.of(7),
    };
    const obj = pack(value);
    assert.equal(
      render({ value, format }),
      format === 'json' ? JSON.stringify(obj) : encodeCompact({ obj })
    );
    const file = new InputFile(value.bytes, 'a.txt');
    const result = decodeRecord(
      encodeRecord({ file, bytes: value.bytes, copy: file }, format),
      format
    );
    assert.equal(result.file, result.copy);
    assert.equal(result.file.fileData, result.bytes);
    assert.equal(result.file.filename, 'a.txt');
    for (const invalid of [
      NaN,
      Infinity,
      -0,
      9007199254740992,
      '\udfff',
      10n ** 128n,
    ]) {
      assert.throws(() => encodeRecord(invalid, format));
    }
  });
}
it('rejects ambiguous or lossy records without exposing their contents', () => {
  for (const [format, inputs] of Object.entries({
    lino: [
      '{}',
      '(object ((str YQ==) obj_9))',
      '(object ((str YQ==) (obj_0: array)) ((str Yg==) (obj_0: array)))',
      '(object ((str YQ==) (int 1)) ((str YQ==) (int 2)))',
      '(null) (null)',
      '(str /w==)',
      '(bool nope)',
      '(int 1.1)',
      '(private',
      '('.repeat(129),
    ],
    json: [
      '(object)',
      '{"a":1,"a":2}',
      '{"__proto__":{}}',
      '["ref","obj_1"]',
      '["define","obj_0",{}]',
      '["bytes","!"]',
      '["integer","01"]',
      '["integer","-0"]',
      '["undefined",1]',
      '["list",null]',
      '9007199254740993',
      '["define","obj_0",{"a":["define","obj_0",{}]}]',
      '["file","path"]',
    ],
  })) {
    for (const text of inputs) {
      assert.throws(() => decodeRecord(text, format), {
        message: 'Invalid Anygram record',
      });
    }
  }
});
