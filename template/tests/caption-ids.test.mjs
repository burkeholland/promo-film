import assert from 'node:assert/strict';
import test from 'node:test';
import { withCaptionIds } from '../lib/caption-ids.mjs';

test('caption ids follow scene and order, not time or text', () => {
  const captions = [
    { from: 1, to: 2, text: 'Same line' },
    { from: 3, to: 4, text: 'Same line' },
  ];
  const original = withCaptionIds('demo', captions);
  const retimed = withCaptionIds('demo', captions.map(caption => ({
    ...caption,
    from: caption.from + 8,
    to: caption.to + 8,
  })));

  assert.deepEqual(original.map(caption => caption.id), ['demo:1', 'demo:2']);
  assert.deepEqual(retimed.map(caption => caption.id), ['demo:1', 'demo:2']);
  assert.deepEqual(original.map(caption => caption.scene), ['demo', 'demo']);
  assert.equal(withCaptionIds('demo', [{ from: 5, text: 'Next' }], original)[0].id, 'demo:3');
  assert.equal(withCaptionIds('title', [{ from: 0, text: 'Same line' }])[0].id, 'title:1');
  assert.deepEqual(withCaptionIds('demo', [
    { id: 'demo:2', from: 0, text: 'Custom id' },
    { from: 1, text: 'Generated id' },
  ]).map(caption => caption.id), ['demo:2', 'demo:3']);
});
