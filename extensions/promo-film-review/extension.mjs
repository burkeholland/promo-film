import { createHash } from 'node:crypto';
import { CanvasError, createCanvas, joinSession } from '@github/copilot-sdk/extension';
import { processReviewQueue } from './delivery.mjs';

const HUB = 'promo-film-preview';
const workers = new Map();
let runtimeSession;

function previewBase(value) {
  let url;
  try { url = new URL(value); }
  catch { throw new CanvasError('invalid_preview_url', 'Enter the printed local Preview URL, including its /<video-name>/ path.'); }
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname)
    || url.username || url.password || url.pathname === '/') {
    throw new CanvasError('invalid_preview_url', 'The review canvas only opens a local promo-film Preview URL with a /<video-name>/ path.');
  }
  url.pathname = url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`;
  url.searchParams.delete('reviewer');
  url.searchParams.delete('scene');
  url.hash = '';
  return url;
}

function reviewerFor(sessionId) {
  if (typeof sessionId !== 'string' || !sessionId) {
    throw new CanvasError('session_unavailable', 'The review canvas could not identify this session.');
  }
  return `session-${createHash('sha256').update(sessionId).digest('hex').slice(0, 32)}`;
}

async function previewInfo(base) {
  let response;
  try {
    response = await fetch(new URL('__whoami', base), { signal: AbortSignal.timeout(6000) });
  } catch (error) {
    throw new CanvasError('preview_unavailable', `The promo-film preview is not answering: ${error?.message || error}`);
  }
  if (!response.ok) throw new CanvasError('preview_unavailable', `The promo-film preview answered ${response.status}.`);
  const info = await response.json().catch(() => null);
  if (info?.hub !== HUB || typeof info.name !== 'string') {
    throw new CanvasError('not_a_promo_preview', 'That address is not a promo-film preview.');
  }
  return info;
}

function report(message) {
  const failed = error => process.stderr.write(`Promo-film review log failed: ${error?.message || error}\n`);
  try { Promise.resolve(runtimeSession.log(`Promo-film review: ${message}`, { level: 'warning' })).catch(failed); }
  catch (error) { failed(error); }
}

function startDeliveryWorker(base, reviewer) {
  const key = `${base.href}|${reviewer}`;
  if (workers.has(key)) return;
  const worker = { stopped: false, lastWarning: 0 };
  workers.set(key, worker);

  const loop = async () => {
    while (!worker.stopped) {
      try {
        await processReviewQueue({
          previewUrl: base,
          reviewer,
          send: message => runtimeSession.send(message),
          report: message => {
            if (Date.now() - worker.lastWarning < 10000) return;
            worker.lastWarning = Date.now();
            report(message);
          },
        });
      } catch (error) {
        if (Date.now() - worker.lastWarning >= 10000) {
          worker.lastWarning = Date.now();
          report(`Could not check the preview's review queue: ${error?.message || error}`);
        }
      }
      await new Promise(resolve => setTimeout(resolve, 1200));
    }
  };
  loop();
}

const canvas = createCanvas({
  id: 'promo-film-review',
  displayName: 'Promo film review',
  description: 'Watch a local promo-film preview, refine captions, add comments, and submit review feedback to this session.',
  inputSchema: {
    type: 'object',
    properties: { previewUrl: { type: 'string', minLength: 1, maxLength: 2048 } },
    required: ['previewUrl'],
    additionalProperties: false,
  },
  open: async ctx => {
    if (!runtimeSession) throw new CanvasError('session_unavailable', 'The review delivery session is not ready.');
    const base = previewBase(ctx.input.previewUrl);
    const info = await previewInfo(base);
    const reviewer = reviewerFor(ctx.sessionId);
    startDeliveryWorker(base, reviewer);
    const url = new URL(base);
    url.searchParams.set('reviewer', reviewer);
    return {
      title: `${info.name} review`,
      status: 'Submit comments and caption changes from the viewer.',
      url: url.href,
    };
  },
});

runtimeSession = await joinSession({ canvases: [canvas] });
