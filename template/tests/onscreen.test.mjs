import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { onScreenCaptions } from '../lib/onscreen.mjs';

test('caption overrides follow stable ids after retiming and equal text stays separate', async () => {
  const root = await mkdtemp(join(tmpdir(), 'promo-film-captions-'));
  try {
    await mkdir(join(root, 'build', 'info'), { recursive: true });
    await mkdir(join(root, 'review'), { recursive: true });
    await writeFile(join(root, 'build', 'info', 'demo.json'), JSON.stringify({
      captions: [
        { id: 'demo:1', from: .25, to: 1.25, text: 'Same line' },
        { id: 'demo:2', from: 1.5, to: 2.5, text: 'Same line' },
      ],
    }));
    await writeFile(join(root, 'review', 'captions.json'), JSON.stringify({
      version: 1,
      drafts: [
        { captionId: 'demo:1', newText: 'Edited first line' },
        { captionId: 'demo:2', newText: 'Same line' },
      ],
    }));

    const result = onScreenCaptions(root, [{ film: 'demo', from: 0, to: 3 }]);
    assert.equal(result.length, 2);
    assert.deepEqual(result.map(caption => ({
      start: caption.start,
      end: caption.end,
      text: caption.lines.join(' '),
    })), [
      { start: .25, end: 1.25, text: 'Edited first line' },
      { start: 1.5, end: 2.5, text: 'Same line' },
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
