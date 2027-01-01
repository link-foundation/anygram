import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { runCorpus } from '../experiments/schema-corpus.mjs';
it('round trips the complete schema and matches actual pinned client serializers', () => {
  const result = runCorpus();
  assert.deepEqual(result.failures, []);
  assert.equal(result.counts.methods, 869);
  assert.equal(result.counts.constructors, 1758);
  assert.equal(result.counts.teleproto, 2623);
  assert.equal(result.counts.gramjs, 1931);
});

import registry from '../src/schema/layer239.json' with { type: 'json' };
import { TlCodec } from '../src/tl.js';

it('also verifies the opt-in layer 239 registry independently of layer 232', () => {
  const codec = new TlCodec({ registry });
  assert.equal(codec.layer, 239);
  const result = runCorpus([], codec);
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.counts, {
    methods: 936,
    constructors: 1870,
    teleproto: 2570,
    gramjs: 1909,
  });
});
