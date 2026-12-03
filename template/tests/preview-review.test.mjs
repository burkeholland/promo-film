import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { processReviewQueue } from '../../extensions/promo-film-review/delivery.mjs';

const template = dirname(dirname(fileURLToPath(import.meta.url)));

async function unusedPort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function waitForPreview(child, url) {
  let lastError;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error(`Preview exited with code ${child.exitCode}.`);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch (error) {
      lastError = error;
    }
    await delay(100);
  }
  throw new Error(`Preview did not start in time${lastError ? `: ${lastError.message}` : '.'}`);
}

async function stopPreview(child) {
  if (!child || child.exitCode !== null) return;
  const exited = once(child, 'exit');
  child.kill();
  await exited;
}

async function startFixture() {
  const root = await mkdtemp(join(tmpdir(), 'promo-film-review-'));
  const port = await unusedPort();
  await mkdir(join(root, 'lib'), { recursive: true });
  await mkdir(join(root, 'film', 'scenes'), { recursive: true });
  await mkdir(join(root, 'build'), { recursive: true });
  await cp(join(template, 'preview.mjs'), join(root, 'preview.mjs'));
  await cp(join(template, 'lib', 'icons.mjs'), join(root, 'lib', 'icons.mjs'));
  await cp(join(template, 'lib', 'preview.html'), join(root, 'lib', 'preview.html'));
  await writeFile(join(root, 'film', 'edit.mjs'), "export const NAME = 'review-test';\n");

  const child = spawn(process.execPath, [join(root, 'preview.mjs'), '--port', String(port)], {
    cwd: root,
    stdio: 'ignore',
    windowsHide: true,
  });
  const previewUrl = `http://127.0.0.1:${port}/review-test/`;
  await waitForPreview(child, previewUrl);
  return { root, child, previewUrl };
}

const captionDraft = (captionId, itemId, text, from = 1) => ({
  captionId, scene: 'demo', itemId, originalText: 'Same line', oldText: 'Same line',
  newText: text, from, updatedAt: 10, revision: 1,
});

const reviewItem = ({ id, captionId, time, oldText, newText, type = 'caption' }) => ({
  id, type, time, frame: Math.round(time * 30), scene: 'demo',
  sceneTime: time, oldText, newText, ...(captionId ? { captionId } : {}),
});

async function postJson(previewUrl, path, value) {
  const response = await fetch(new URL(path, previewUrl), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(value),
    signal: AbortSignal.timeout(5000),
  });
  return { response, data: await response.json() };
}

test('review state persists caption drafts, comments, and one-time delivery receipts', async () => {
  const fixture = await startFixture();
  const { root, child, previewUrl } = fixture;
  const reviewer = 'reviewer-test';
  const items = [
    reviewItem({ id: 'caption:one', captionId: 'demo:1', time: 1, oldText: 'Same line', newText: 'First edit' }),
    reviewItem({ id: 'caption:two', captionId: 'demo:2', time: 2, oldText: 'Same line', newText: 'Second edit' }),
    reviewItem({ id: 'comment:one', type: 'comment', time: 3, oldText: '', newText: 'Check the title timing.' }),
  ];

  try {
    const note = { id: '11111111-1111-4111-8111-111111111111', line: '0:03.00 (frame 90) demo @ 3.00s: Check the title timing.' };
    const firstNote = await postJson(previewUrl, 'notes', note);
    assert.equal(firstNote.response.status, 201);
    const duplicateNote = await postJson(previewUrl, 'notes', note);
    assert.equal(duplicateNote.data.duplicate, true);
    const noteText = await (await fetch(new URL('notes', previewUrl))).text();
    assert.equal((noteText.match(/promo-film-id:11111111-1111-4111-8111-111111111111/g) || []).length, 1);

    const savedDrafts = await postJson(previewUrl, 'review/drafts', {
      drafts: [captionDraft('demo:1', 'draft-one', 'First edit'), captionDraft('demo:2', 'draft-two', 'Second edit', 2)],
    });
    assert.equal(savedDrafts.response.status, 200);
    assert.equal(savedDrafts.data.drafts.length, 2);

    const batch = { submissionId: 'submission-one', reviewer, items, drafts: savedDrafts.data.drafts };
    const accepted = await postJson(previewUrl, 'review/submit', batch);
    assert.equal(accepted.response.status, 201);
    assert.equal(accepted.data.submission.items.length, 3);
    const duplicate = await postJson(previewUrl, 'review/submit', batch);
    assert.equal(duplicate.data.duplicate, true);
    assert.equal(duplicate.data.knownItemIds.length, 3);

    const queuedResponse = await fetch(new URL(`review/queue?reviewer=${reviewer}`, previewUrl));
    const queued = await queuedResponse.json();
    assert.equal(queued.name, 'review-test');
    assert.equal(queued.submissions.length, 1);

    const claims = await Promise.all([
      postJson(previewUrl, 'review/claim', { reviewer, submissionId: batch.submissionId }),
      postJson(previewUrl, 'review/claim', { reviewer, submissionId: batch.submissionId }),
    ]);
    assert.deepEqual(claims.map(result => result.response.status).sort(), [200, 409]);

    const failed = await postJson(previewUrl, 'review/fail', {
      reviewer, submissionId: batch.submissionId, error: 'Test delivery failure.',
    });
    assert.equal(failed.data.sent, false);
    assert.equal(failed.data.submission.status, 'failed');
    assert.equal(failed.data.submission.messageId, undefined);
    const failedQueue = await (await fetch(new URL(`review/queue?reviewer=${reviewer}`, previewUrl))).json();
    assert.equal(failedQueue.submissions.length, 0);

    const persisted = JSON.parse(await readFile(join(root, 'review', 'submissions.json'), 'utf8'));
    assert.equal(persisted.submissions.length, 1);
    assert.equal(persisted.submissions[0].items.length, 3);
    assert.deepEqual(new Set(persisted.submissions[0].items.map(item => item.id)), new Set(items.map(item => item.id)));
    const state = await (await fetch(new URL(`review/state?reviewer=${reviewer}`, previewUrl))).json();
    assert.equal(state.submissions[0].status, 'failed');
  } finally {
    await stopPreview(child);
    await rm(root, { recursive: true, force: true });
  }
});

test('delivery worker sends a queued submission once and leaves failed or ambiguous deliveries unsent', async () => {
  const fixture = await startFixture();
  const { root, child, previewUrl } = fixture;
  const reviewer = 'reviewer-worker';

  async function submit(id, items = [reviewItem({ id: `comment:${id}`, type: 'comment', time: 4, oldText: '', newText: 'Review this frame.' })]) {
    const result = await postJson(previewUrl, 'review/submit', {
      submissionId: id,
      reviewer,
      items,
    });
    assert.equal(result.response.status, 201);
  }

  try {
    await submit('success-one', [
      reviewItem({ id: 'caption:success-one', captionId: 'demo:1', time: 4.25, oldText: 'Original caption', newText: 'Refined caption' }),
      reviewItem({ id: 'comment:success-one', type: 'comment', time: 4, oldText: '', newText: 'Review this frame.' }),
    ]);
    let sendCount = 0;
    const send = async ({ prompt }) => {
      sendCount++;
      assert.match(prompt, /Cut time: 4\.00s; frame: 120; scene: demo; scene time: 4\.00s/);
      assert.match(prompt, /Old text: ""/);
      assert.match(prompt, /New text: "Review this frame\."/);
      assert.match(prompt, /Caption edit \(caption:success-one\)/);
      assert.match(prompt, /Cut time: 4\.25s; frame: 128; scene: demo; scene time: 4\.25s/);
      assert.match(prompt, /Old text: "Original caption"/);
      assert.match(prompt, /New text: "Refined caption"/);
      assert.match(prompt, /Caption ID: demo:1/);
      return 'agent-message-1';
    };
    const sent = await processReviewQueue({ previewUrl, reviewer, send });
    assert.deepEqual(sent, { queued: 1, sent: 1 });
    await processReviewQueue({ previewUrl, reviewer, send });
    assert.equal(sendCount, 1);

    await submit('failed-one');
    let failedSendCount = 0;
    const failed = await processReviewQueue({
      previewUrl, reviewer,
      send: async () => { failedSendCount++; throw new Error('Session is unavailable.'); },
    });
    assert.equal(failed.sent, 0);
    await processReviewQueue({
      previewUrl, reviewer,
      send: async () => { failedSendCount++; return 'must-not-send'; },
    });
    assert.equal(failedSendCount, 1);

    await submit('ambiguous-one');
    const warnings = [];
    const ambiguous = await processReviewQueue({
      previewUrl, reviewer,
      send: async () => ({ accepted: true }),
      report: message => warnings.push(message),
    });
    assert.equal(ambiguous.sent, 0);
    assert.match(warnings[0], /remains saved in the sending state/);
    const state = await (await fetch(new URL(`review/state?reviewer=${reviewer}`, previewUrl))).json();
    const byId = new Map(state.submissions.map(submission => [submission.id, submission.status]));
    assert.equal(byId.get('success-one'), 'sent');
    assert.equal(byId.get('failed-one'), 'failed');
    assert.equal(byId.get('ambiguous-one'), 'sending');

    const data = JSON.parse(await readFile(join(root, 'review', 'submissions.json'), 'utf8'));
    assert.equal(data.submissions.length, 3);
    assert.equal(data.submissions.filter(submission => submission.status === 'sent').length, 1);
    assert.equal(data.submissions.find(submission => submission.id === 'success-one').messageId, 'agent-message-1');
  } finally {
    await stopPreview(child);
    await rm(root, { recursive: true, force: true });
  }
});
