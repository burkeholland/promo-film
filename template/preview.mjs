// Plays the edit in a browser, live, with the recording's sound: nothing is
// rendered, so a change shows up as soon as the file is saved. This is where
// a cut gets watched and notes get written; render.mjs is only for the files
// that leave the building.
//
//   node preview.mjs                 serves http://127.0.0.1:4747/<name>/
//   node preview.mjs --port 5000     another port for every video's address
//
// <name> is the video's NAME in film/edit.mjs. Under it:
//   /<name>/                the whole edit (film/edit.mjs)
//   /<name>/?scene=demo     one scene, with its part's sound if the edit plays it
//   /<name>/#t=72.4         opens at 72.4 s
//
// Every video being previewed on this computer is a path on the one port, so
// an address names its video and can never show another one. The first
// preview to start opens the port (the front door) and passes each request on
// to the preview it names; later ones ask it for a path. When the one holding
// the door stops, another takes it over within a few seconds and the
// addresses stay the same. http://127.0.0.1:4747/ lists what is running.
// Give a person the address this prints, never one from memory.
//
// In the page: Space plays, the arrows step a frame (Shift: a second),
// [ and ] jump between parts, Home and End go to the ends, L loops the part
// you are in, N writes a note, M mutes, F goes fullscreen and ? lists the
// keys. Notes are kept in review/notes.md with the time, the scene and the
// scene's own time, which is what a fix needs.
//
// Saving a file in film/ updates the open page in place: the cut, the words
// and the films refresh and a video that is playing keeps playing. Saving
// lib/preview.html reloads the page, back where it was.
//
// Export video and Quick draft run deliver.mjs (with --draft for the quick
// one) and Download hands over the newest build/<NAME>*.mp4, so a person can
// get a file without a terminal. One export runs at a time.
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync, statSync, watch } from 'node:fs';
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { fetchIcon, iconName } from './lib/icons.mjs';

const here = dirname(fileURLToPath(import.meta.url));
// 4747 and not 4173: that one is Vite's preview port, and older copies of
// this file still take it.
const { values: options } = parseArgs({ options: { port: { type: 'string', default: '4747' } } });
const DOOR = Number(options.port);
// How a front door says it is one of these, and not some other server.
const HUB = 'promo-film-preview';
const NOTES = join(here, 'review', 'notes.md');
const CAPTIONS = join(here, 'review', 'captions.json');
const SUBMISSIONS = join(here, 'review', 'submissions.json');
const BUILD = join(here, 'build');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};
const MOUNTS = [['/film/', join(here, 'film')], ['/lib/', join(here, 'lib')], ['/media/', join(here, 'assets', 'video')], ['/sounds/', join(here, 'assets', 'sounds')], ['/build/', BUILD]];

// Sends a file as it is read. A browser that stops asking (a seek, a closed tab)
// closes the file, and a file that cannot be read ends the answer instead of
// crashing the server.
function stream(response, file, options) {
  const source = createReadStream(file, options);
  source.on('error', () => response.destroy());
  response.on('close', () => source.destroy());
  source.pipe(response);
}

// A file, whole or the range a <video> asks for when it seeks.
async function sendFile(request, response, file) {
  const type = TYPES[extname(file).toLowerCase()];
  let info;
  try { info = type && await stat(file); } catch { info = null; }
  if (!info?.isFile()) { response.writeHead(404).end(); return; }
  const headers = { 'content-type': type, 'cache-control': 'no-store', 'accept-ranges': 'bytes' };
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range || '');
  if (!range) {
    response.writeHead(200, { ...headers, 'content-length': info.size });
    stream(response, file);
    return;
  }
  const start = range[1] ? Number(range[1]) : Math.max(0, info.size - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(Number(range[2]), info.size - 1) : info.size - 1;
  if (!(start <= end)) { response.writeHead(416, { 'content-range': `bytes */${info.size}` }).end(); return; }
  response.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${info.size}`, 'content-length': end - start + 1 });
  stream(response, file, { start, end });
}

async function body(request, limit = 262144) {
  let text = '';
  for await (const chunk of request) {
    text += chunk;
    if (Buffer.byteLength(text, 'utf8') > limit) {
      const error = new Error(`Request body exceeds ${limit} bytes.`);
      error.statusCode = 413;
      throw error;
    }
  }
  try { return JSON.parse(text); }
  catch {
    const error = new Error('Request body is not valid JSON.');
    error.statusCode = 400;
    throw error;
  }
}

// ------------------------------------------------------------ export
// The video's name is read when asked, so a renamed NAME needs no restart.
async function videoName() {
  const text = await readFile(join(here, 'film', 'edit.mjs'), 'utf8');
  return /export const NAME\s*=\s*['"]([^'"]+)['"]/.exec(text)?.[1] || 'promo';
}

// The newest finished video (or draft) in build/, or null.
async function newestVideo(draft) {
  const name = await videoName();
  const pattern = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(-.+)?\\.mp4$`);
  let best = null;
  for (const file of existsSync(BUILD) ? await readdir(BUILD) : []) {
    if (!pattern.test(file) || file.endsWith('-draft.mp4') !== draft) continue;
    const info = await stat(join(BUILD, file));
    if (!best || info.mtimeMs > best.time) best = { file, time: info.mtimeMs, size: info.size };
  }
  return best;
}

let job = null;
function startExport(draft) {
  const child = spawn(process.execPath, ['deliver.mjs', ...(draft ? ['--draft'] : [])], { cwd: here, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  job = { draft, running: true, ok: null, started: Date.now(), ended: null, lines: [] };
  const mine = job;
  const keep = data => {
    // Progress lines end in \r, so they are lines too.
    mine.lines.push(...String(data).split(/\r?\n|\r/).filter(line => line.trim()));
    if (mine.lines.length > 200) mine.lines.splice(0, mine.lines.length - 200);
  };
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);
  const finish = ok => { if (mine.running) Object.assign(mine, { running: false, ok, ended: Date.now() }); };
  child.on('error', error => { keep(error.message); finish(false); });
  child.on('exit', code => finish(code === 0));
}
async function exportState() {
  const [video, draftVideo] = await Promise.all([newestVideo(false), newestVideo(true)]);
  return {
    running: Boolean(job?.running), draft: job?.draft ?? null, ok: job?.ok ?? null,
    seconds: job ? Math.round(((job.ended ?? Date.now()) - job.started) / 1000) : 0,
    log: job ? job.lines.slice(-40) : [],
    video: video && { file: video.file, size: video.size, time: video.time },
    draftVideo: draftVideo && { file: draftVideo.file, size: draftVideo.size, time: draftVideo.time },
  };
}
const json = (response, value, status = 200) => response.writeHead(status, { 'content-type': TYPES['.json'], 'cache-control': 'no-store' }).end(JSON.stringify(value));
const text = (response, status, words) => response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }).end(words);
const goTo = (response, where) => response.writeHead(302, { location: where, 'cache-control': 'no-store' }).end();

const record = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const validReviewer = value => typeof value === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(value);
const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 200 && !/[\u0000-\u001f]/.test(value);
const validText = (value, limit = 5000) => typeof value === 'string' && value.length <= limit;
const emptyCaptions = () => ({ version: 1, drafts: [] });
const emptySubmissions = () => ({ version: 1, submissions: [] });
const reviewerLastSeen = new Map();
let reviewWrites = Promise.resolve();

function reviewOperation(work) {
  const result = reviewWrites.then(work, work);
  reviewWrites = result.then(() => undefined, () => undefined);
  return result;
}

async function writeTextAtomic(file, content) {
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, 'utf8');
    await rename(temporary, file);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

async function writeJsonAtomic(file, value) {
  await writeTextAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}

async function readJson(file, fallback) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return fallback();
    throw error;
  }
}

async function readCaptionState() {
  const state = await readJson(CAPTIONS, emptyCaptions);
  if (!record(state) || state.version !== 1 || !Array.isArray(state.drafts)) throw new Error('review/captions.json has an unsupported format.');
  return state;
}

async function readSubmissionState() {
  const state = await readJson(SUBMISSIONS, emptySubmissions);
  if (!record(state) || state.version !== 1 || !Array.isArray(state.submissions)) throw new Error('review/submissions.json has an unsupported format.');
  return state;
}

async function readNotesText() {
  let content = '';
  try { content = await readFile(NOTES, 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  let changed = false;
  const normalized = content.replace(/^- \[[ x]\] .*(?:\r?\n|$)/gm, line => {
    const ending = line.endsWith('\r\n') ? '\r\n' : line.endsWith('\n') ? '\n' : '';
    const item = line.slice(0, line.length - ending.length);
    if (/<!-- promo-film-id:[a-f0-9-]{36} -->$/.test(item)) return line;
    changed = true;
    return `${item} <!-- promo-film-id:${randomUUID()} -->${ending}`;
  });
  if (changed) await writeTextAtomic(NOTES, normalized);
  return normalized;
}

function normalizeCaptionDraft(value) {
  if (!record(value)
    || !validId(value.captionId)
    || typeof value.scene !== 'string' || value.scene.length > 120
    || !validId(value.itemId)
    || !validText(value.originalText) || !validText(value.oldText) || !validText(value.newText)
    || !Number.isFinite(value.from) || value.from < 0
    || !Number.isFinite(value.updatedAt) || value.updatedAt < 0
    || !Number.isInteger(value.revision) || value.revision < 0) return null;
  return {
    captionId: value.captionId, scene: value.scene, itemId: value.itemId,
    originalText: value.originalText, oldText: value.oldText, newText: value.newText,
    from: value.from, updatedAt: value.updatedAt, revision: value.revision,
  };
}

function mergeCaptionDrafts(state, values) {
  if (!Array.isArray(values) || values.length > 500) return false;
  for (const value of values) {
    const draft = normalizeCaptionDraft(value);
    if (!draft) return false;
    const at = state.drafts.findIndex(entry => entry.captionId === draft.captionId);
    const current = state.drafts[at];
    if (current && (current.updatedAt > draft.updatedAt
      || (current.updatedAt === draft.updatedAt && current.revision > draft.revision))) continue;
    if (at < 0) state.drafts.push(draft);
    else state.drafts[at] = draft;
  }
  return true;
}

function normalizeReviewItem(value) {
  if (!record(value)
    || !validId(value.id)
    || !['comment', 'caption'].includes(value.type)
    || !Number.isFinite(value.time) || value.time < 0
    || !Number.isInteger(value.frame) || value.frame < 0
    || typeof value.scene !== 'string' || !value.scene || value.scene.length > 120
    || !(value.sceneTime === null || (Number.isFinite(value.sceneTime) && value.sceneTime >= 0))
    || !validText(value.oldText) || !validText(value.newText)) return null;
  if (value.type === 'caption' && !validId(value.captionId)) return null;
  return {
    id: value.id, type: value.type, time: value.time, frame: value.frame,
    scene: value.scene, sceneTime: value.sceneTime,
    oldText: value.oldText, newText: value.newText,
    ...(value.type === 'caption' ? { captionId: value.captionId } : {}),
  };
}

function knownReviewIds(submissions) {
  return [...new Set(submissions.flatMap(submission => Array.isArray(submission.items) ? submission.items.map(item => item.id) : []))];
}

function connectedReviewer(reviewer) {
  return Boolean(reviewer && Date.now() - (reviewerLastSeen.get(reviewer) || 0) < 5000);
}
// Only this computer's own pages may talk to a preview: a request has to be
// addressed to it by its loopback name, and one that changes something has
// to come from one of its own pages.
const local = value => { try { return ['127.0.0.1', 'localhost'].includes(new URL(value).hostname); } catch { return false; } };
const allowed = request => local(`http://${request.headers.host}`) && (request.method === 'GET' || !request.headers.origin || local(request.headers.origin));

// This video's path: its NAME, in the letters an address can hold.
const slug = (await videoName()).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'promo';

// ------------------------------------------------------------ this video
// The video's own server, on a port of its own. It answers under /<slug>/
// only, so a request meant for another video gets a 404 and not this one.
const listeners = new Set();
const server = createServer(async (request, response) => {
  try {
    if (!allowed(request)) return text(response, 403, 'Previews only answer pages on this computer.');
    const url = new URL(request.url, 'http://localhost');
    const whole = decodeURIComponent(url.pathname);
    if (whole === '/' || whole === `/${slug}`) return goTo(response, `/${slug}/${url.search}`);
    if (!whole.startsWith(`/${slug}/`)) return text(response, 404, `This is the preview of "${slug}". Its address ends in /${slug}/`);
    const path = whole.slice(slug.length + 1);
    if (path === '/') return await sendFile(request, response, join(here, 'lib', 'preview.html'));
    // Which video this is, so an address can be checked before it is given out.
    if (path === '/__whoami') return json(response, { hub: HUB, name: slug, root: here, pid: process.pid });
    if (path === '/events') {
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      response.write('retry: 1000\n\n');
      listeners.add(response);
      const drop = () => listeners.delete(response);
      request.on('close', drop);
      response.on('close', drop);
      response.on('error', drop);
      return;
    }
    if (path === '/scenes') {
      const names = (await readdir(join(here, 'film', 'scenes'))).filter(name => name.endsWith('.mjs')).map(name => name.slice(0, -4)).sort();
      response.writeHead(200, { 'content-type': TYPES['.json'], 'cache-control': 'no-store' }).end(JSON.stringify(names));
      return;
    }
    if (path === '/notes' && request.method === 'GET') {
      const content = await reviewOperation(readNotesText);
      response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }).end(content);
      return;
    }
    if (path === '/notes' && request.method === 'POST') {
      const input = await body(request, 20000);
      if (!record(input) || !validText(input.line, 1000) || !input.line.trim()
        || !validId(input.id)) return json(response, { error: 'A note needs text and a stable id.' }, 400);
      const result = await reviewOperation(async () => {
        let content = await readNotesText();
        const marker = `<!-- promo-film-id:${input.id} -->`;
        if (content.includes(marker)) return { id: input.id, duplicate: true };
        if (!content) content = '# Review notes\n\nOne line per note: the time in the cut, the frame, the scene and its own time. Tick a box when its note is done. Each note has a hidden id for submission.\n\n';
        const line = input.line.replace(/\s+/g, ' ').trim();
        content += `${content.endsWith('\n') ? '' : '\n'}- [ ] ${line} ${marker}\n`;
        await writeTextAtomic(NOTES, content);
        return { id: input.id, duplicate: false };
      });
      return json(response, result, result.duplicate ? 200 : 201);
    }
    if (path === '/review/state' && request.method === 'GET') {
      const reviewer = url.searchParams.get('reviewer');
      if (reviewer && !validReviewer(reviewer)) return json(response, { error: 'Invalid reviewer id.' }, 400);
      const state = await reviewOperation(async () => {
        const [captions, submissions] = await Promise.all([readCaptionState(), readSubmissionState()]);
        const visible = reviewer
          ? submissions.submissions.filter(item => item.reviewer === reviewer || item.reviewer === null)
          : submissions.submissions;
        return {
          drafts: captions.drafts,
          submissions: visible,
          knownItemIds: knownReviewIds(submissions.submissions),
          connected: connectedReviewer(reviewer),
        };
      });
      return json(response, state);
    }
    if (path === '/review/drafts' && request.method === 'POST') {
      const input = await body(request);
      if (!record(input)) return json(response, { error: 'Caption drafts must be an object.' }, 400);
      const state = await reviewOperation(async () => {
        const captions = await readCaptionState();
        if (!mergeCaptionDrafts(captions, input.drafts)) return null;
        await writeJsonAtomic(CAPTIONS, captions);
        return captions;
      });
      if (!state) return json(response, { error: 'Invalid caption draft data.' }, 400);
      return json(response, { saved: true, drafts: state.drafts });
    }
    if (path === '/review/submit' && request.method === 'POST') {
      const input = await body(request);
      if (!record(input) || !validId(input.submissionId)
        || !(input.reviewer === null || validReviewer(input.reviewer))
        || !Array.isArray(input.items) || input.items.length < 1 || input.items.length > 200) {
        return json(response, { error: 'A review submission needs an id, reviewer and 1-200 items.' }, 400);
      }
      const items = input.items.map(normalizeReviewItem);
      if (items.some(item => !item) || new Set(items.map(item => item.id)).size !== items.length) {
        return json(response, { error: 'Review items need unique ids, locations and old/new text.' }, 400);
      }
      const result = await reviewOperation(async () => {
        const captions = await readCaptionState();
        if (input.drafts !== undefined && !mergeCaptionDrafts(captions, input.drafts)) return null;
        const state = await readSubmissionState();
        const existing = state.submissions.find(item => item.id === input.submissionId);
        if (existing) return { submission: existing, duplicate: true, state };
        const previouslyStored = new Set(knownReviewIds(state.submissions));
        const fresh = items.filter(item => !previouslyStored.has(item.id));
        if (!fresh.length) return { submission: null, duplicate: true, state };
        const submission = {
          id: input.submissionId, reviewer: input.reviewer, status: 'queued',
          createdAt: new Date().toISOString(), items: fresh,
        };
        state.submissions.push(submission);
        await writeJsonAtomic(CAPTIONS, captions);
        await writeJsonAtomic(SUBMISSIONS, state);
        return { submission, duplicate: false, state };
      });
      if (!result) return json(response, { error: 'Invalid caption draft data.' }, 400);
      return json(response, {
        accepted: true, duplicate: result.duplicate, submission: result.submission,
        knownItemIds: knownReviewIds(result.state.submissions),
        connected: connectedReviewer(input.reviewer),
      }, result.duplicate ? 200 : 201);
    }
    if (path === '/review/queue' && request.method === 'GET') {
      const reviewer = url.searchParams.get('reviewer');
      if (!reviewer || !validReviewer(reviewer)) return json(response, { error: 'A valid reviewer id is required.' }, 400);
      reviewerLastSeen.set(reviewer, Date.now());
      const state = await reviewOperation(async () => {
        const submissions = await readSubmissionState();
        return submissions.submissions.filter(item => item.status === 'queued' && (item.reviewer === reviewer || item.reviewer === null));
      });
      return json(response, { name: slug, submissions: state });
    }
    if (path === '/review/claim' && request.method === 'POST') {
      const input = await body(request, 20000);
      if (!record(input) || !validReviewer(input.reviewer) || !validId(input.submissionId)) return json(response, { error: 'A valid reviewer and submission id are required.' }, 400);
      const result = await reviewOperation(async () => {
        const state = await readSubmissionState();
        const submission = state.submissions.find(item => item.id === input.submissionId);
        if (!submission) return { status: 404 };
        if (submission.status !== 'queued' || (submission.reviewer !== null && submission.reviewer !== input.reviewer)) return { status: 409, current: submission };
        submission.reviewer = input.reviewer;
        submission.status = 'sending';
        submission.claimedAt = new Date().toISOString();
        await writeJsonAtomic(SUBMISSIONS, state);
        return { status: 200, submission };
      });
      return result.status === 200
        ? json(response, { claimed: true, submission: result.submission })
        : json(response, { claimed: false, status: result.current?.status ?? 'not_found' }, result.status);
    }
    if (path === '/review/complete' && request.method === 'POST') {
      const input = await body(request, 20000);
      if (!record(input) || !validReviewer(input.reviewer) || !validId(input.submissionId) || !validText(input.messageId, 200)) {
        return json(response, { error: 'A delivery receipt needs a reviewer, submission id and message id.' }, 400);
      }
      const result = await reviewOperation(async () => {
        const state = await readSubmissionState();
        const submission = state.submissions.find(item => item.id === input.submissionId);
        if (!submission) return { status: 404 };
        if (submission.status !== 'sending' || submission.reviewer !== input.reviewer) return { status: 409 };
        submission.status = 'sent';
        submission.messageId = input.messageId;
        submission.sentAt = new Date().toISOString();
        await writeJsonAtomic(SUBMISSIONS, state);
        return { status: 200, submission };
      });
      return result.status === 200
        ? json(response, { sent: true, submission: result.submission })
        : json(response, { error: result.status === 404 ? 'Submission not found.' : 'Submission is not owned by this delivery.' }, result.status);
    }
    if (path === '/review/fail' && request.method === 'POST') {
      const input = await body(request, 20000);
      if (!record(input) || !validReviewer(input.reviewer) || !validId(input.submissionId) || !validText(input.error, 1000)) {
        return json(response, { error: 'A delivery failure needs a reviewer, submission id and error.' }, 400);
      }
      const result = await reviewOperation(async () => {
        const state = await readSubmissionState();
        const submission = state.submissions.find(item => item.id === input.submissionId);
        if (!submission) return { status: 404 };
        if (submission.status !== 'sending' || submission.reviewer !== input.reviewer) return { status: 409 };
        submission.status = 'failed';
        submission.error = input.error;
        submission.failedAt = new Date().toISOString();
        await writeJsonAtomic(SUBMISSIONS, state);
        return { status: 200, submission };
      });
      return result.status === 200
        ? json(response, { sent: false, submission: result.submission })
        : json(response, { error: result.status === 404 ? 'Submission not found.' : 'Submission is not owned by this delivery.' }, result.status);
      return;
    }
    if (path === '/export' && request.method === 'GET') return json(response, await exportState());
    if (path === '/export' && request.method === 'POST') {
      if (job?.running) return json(response, await exportState(), 409);
      startExport(new URL(request.url, 'http://localhost').searchParams.get('draft') === '1');
      return json(response, await exportState());
    }
    const mount = MOUNTS.find(([prefix]) => path.startsWith(prefix));
    const file = mount && resolve(mount[1], path.slice(mount[0].length));
    if (!file || !file.startsWith(mount[1] + sep)) { response.writeHead(404).end(); return; }
    // A Lucide icon the kit asks for and does not have yet is downloaded.
    if (!existsSync(file) && iconName(file)) await fetchIcon(iconName(file));
    await sendFile(request, response, file);
  } catch (error) {
    if (!response.headersSent) return text(response, error.statusCode || 500, String(error.message || error));
    response.end(String(error.message || error));
  }
});

// Every open page hears about a change, so it can update itself.
const tell = message => {
  for (const listener of listeners) {
    try { listener.write(message); } catch { listeners.delete(listener); }
  }
};
// A comment line every so often keeps the stream open through idle stretches
// and shows a page that its server has gone.
setInterval(() => tell(': ping\n\n'), 15000).unref();

// Saving a file in film/ updates the pages already open: they get the names
// of what changed and refresh the cut and the films in place, so a video that
// is playing keeps playing. Downloaded icons and an editor's temporary files
// are not changes.
const isFolder = name => { try { return statSync(join(here, 'film', name)).isDirectory(); } catch { return false; } };
const quiet = name => /^assets\/icons(\/|$)/.test(name)
  || /(^|\/)(\.[^/]*|[^/]*~|[^/]*\.(tmp|temp|swp|swx|bak|log|part|crdownload))$/i.test(name)
  || isFolder(name);
const changed = new Set();
let pending = null;
watch(join(here, 'film'), { recursive: true }, (event, filename) => {
  const name = String(filename || '').replace(/\\/g, '/');
  if (name && quiet(name)) return;
  changed.add(name || '*');
  clearTimeout(pending);
  pending = setTimeout(() => {
    const files = [...changed].slice(0, 30);
    changed.clear();
    tell(`data: ${JSON.stringify({ files })}\n\n`);
  }, 150);
}).on('error', () => {});
// The page itself is different: it reloads, back where it was. Windows reports
// one save as two changes, and a touch is not a change, so it only reloads
// when the text of the page is not the text the open pages already have.
const PAGE = join(here, 'lib', 'preview.html');
const pageHash = () => readFile(PAGE).then(text => createHash('sha1').update(text).digest('hex'));
let pageSeen = null;
pageHash().then(hash => { pageSeen ??= hash; }, () => {});
let paging = null;
watch(join(here, 'lib'), (event, filename) => {
  if (filename !== 'preview.html') return;
  clearTimeout(paging);
  paging = setTimeout(async () => {
    const hash = await pageHash().catch(() => null);
    if (!hash || hash === pageSeen) return;
    pageSeen = hash;
    tell('data: {"page":true}\n\n');
  }, 200);
}).on('error', () => {});

// ------------------------------------------------------------ the front door
// The one port every video's address is on. Whichever preview holds it keeps
// a list of the videos being previewed, by path, and passes each request on
// to the server of the video it names.
const videos = new Map(); // path -> { name, port, root, seen }
const STALE = 6000;
// Gives a video its path: the one it has, the one it had under the last
// door (`want`), or its name, with a number after it when another folder's
// video has that name.
function mount({ name, want, port, root }) {
  for (const [key, video] of videos) {
    if (video.root === root) { Object.assign(video, { name, port, seen: Date.now() }); return key; }
  }
  let key = typeof want === 'string' && /^[a-z0-9_-]+$/.test(want) && !videos.has(want) ? want : name;
  for (let n = 2; videos.has(key); n++) key = `${name}-${n}`;
  videos.set(key, { name, port, root, seen: Date.now() });
  return key;
}
// A preview that stopped asking has stopped.
function prune() {
  for (const [key, video] of videos) if (video.root !== here && Date.now() - video.seen > STALE) videos.delete(key);
}
const escape = value => String(value).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
function listing(response, status, lead) {
  const rows = [...videos].map(([key, video]) => `<li><a href="/${key}/">${escape(key)}</a><small>${escape(video.root)}</small></li>`).join('');
  response.writeHead(status, { 'content-type': TYPES['.html'], 'cache-control': 'no-store' }).end(`<!doctype html><meta charset="utf-8"><title>Previews</title><meta http-equiv="refresh" content="4">
<style>body { margin: 48px; background: #0d1117; color: #e6edf3; font: 15px/1.5 'Segoe UI', system-ui, sans-serif; } a { color: #4493f8; font-size: 20px; font-weight: 600; text-decoration: none; } li { margin: 14px 0; } small { display: block; color: #8b949e; } p { color: #8b949e; }</style>
<h1>Previews</h1><p>${escape(lead)}</p><ul>${rows || '<li>None is running. Start one with: node preview.mjs</li>'}</ul>`);
}
// Passes a request on to a video's own server and its answer back, as it
// comes: a seek's byte range, a long-lived reload stream, a download.
function forward(request, response, key, video, path) {
  const upstream = httpRequest({ host: '127.0.0.1', port: video.port, method: request.method, path, headers: { ...request.headers, host: `127.0.0.1:${video.port}` } }, reply => {
    response.writeHead(reply.statusCode, reply.headers);
    reply.pipe(response);
  });
  upstream.on('error', () => {
    // Its server is gone: the video is no longer being previewed.
    if (video.root !== here) videos.delete(key);
    if (!response.headersSent) text(response, 502, `The preview of "${key}" has stopped. Start it again with: node preview.mjs`);
    else response.destroy();
  });
  response.on('close', () => upstream.destroy());
  request.pipe(upstream);
}
const door = createServer(async (request, response) => {
  try {
    if (!allowed(request)) return text(response, 403, 'Previews only answer pages on this computer.');
    prune();
    const [, first, rest] = /^\/([^/?#]*)(.*)$/.exec(request.url) || [];
    const key = decodeURIComponent(first ?? '');
    if (key === '__previews' && request.method === 'POST') {
      const entry = await body(request);
      const fits = /^[a-z0-9_-]+$/.test(entry.name ?? '') && Number.isInteger(entry.port) && typeof entry.root === 'string';
      return fits ? json(response, { hub: HUB, name: mount(entry) }) : json(response, { hub: HUB, error: 'A preview gives its name, port and root.' }, 400);
    }
    if (key === '__previews') return json(response, { hub: HUB, videos: [...videos].map(([name, video]) => ({ name, port: video.port, root: video.root })) });
    if (!key) return listing(response, 200, 'Every video being previewed on this computer. Each has its own address.');
    const video = videos.get(key);
    if (!video) return listing(response, 404, `No preview called "${key}" is running. These are:`);
    if (!rest || rest[0] !== '/') return goTo(response, `/${key}/${rest}`);
    forward(request, response, key, video, `/${video.name}${rest}`);
  } catch (error) {
    if (!response.headersSent) response.writeHead(500);
    response.end(String(error.message || error));
  }
});

// ------------------------------------------------------------ start
// events.once() rejects its 'listening' promise when 'error' fires, so the
// two are listened for by hand: a busy port is an answer, not a throw.
const listen = (which, port) => new Promise(done => {
  const failed = error => { which.off('listening', ready); done({ error }); };
  const ready = () => { which.off('error', failed); done({ port: which.address().port }); };
  which.once('error', failed);
  which.once('listening', ready);
  which.listen(port, '127.0.0.1');
});
const mine = await listen(server, 0);
if (mine.error) throw mine.error;

let holding = false; // this preview holds the front door
let mounted = slug; // this video's path under the door
let address = null;
let unready = null;
// Asks the front door for a path. Answers { name }, { closed: true } when
// nothing listens on the port, { stranger: true } when something else does,
// or {} when the door did not answer in time.
async function knock() {
  try {
    const reply = await fetch(`http://127.0.0.1:${DOOR}/__previews`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: slug, want: mounted, port: mine.port, root: here }), signal: AbortSignal.timeout(1500),
    });
    const answer = await reply.json().catch(() => null);
    return answer?.hub === HUB && answer.name ? { name: answer.name } : { stranger: true };
  } catch (error) {
    return error.cause?.code === 'ECONNREFUSED' ? { closed: true } : {};
  }
}
// The address is checked before it is said: it has to answer as this folder.
async function announce(url, note) {
  if (url === address) return;
  const who = await fetch(`${url}__whoami`, { signal: AbortSignal.timeout(1500) }).then(reply => reply.json()).catch(() => null);
  if (who?.root !== here) {
    if (unready !== url) console.log(`Not ready: ${url} does not answer as this video yet.`);
    unready = url;
    return;
  }
  address = url;
  console.log(`Preview: ${url}`);
  if (note) console.log(note);
}
// Finds this video's address, and keeps it: asks the door again every
// second or so, and takes the door over when whoever held it has gone.
async function settle() {
  if (holding) { mount({ name: slug, want: mounted, port: mine.port, root: here }); return; }
  const answer = await knock();
  if (answer.closed) {
    const opened = await listen(door, DOOR);
    if (opened.error && opened.error.code !== 'EADDRINUSE') throw opened.error;
    // Another preview got there first: ask it next time.
    if (opened.error) return;
    holding = true;
    answer.name = mount({ name: slug, want: mounted, port: mine.port, root: here });
  }
  if (answer.name) {
    mounted = answer.name;
    await announce(`http://127.0.0.1:${DOOR}/${mounted}/`);
  } else if (answer.stranger) {
    await announce(`http://127.0.0.1:${mine.port}/${slug}/`, `Port ${DOOR} is held by something that is not this preview, so this video is on a port of its own for now.\nStop what is on ${DOOR} (or start every preview with the same --port) and this address moves there by itself.`);
  }
}
for (let tries = 0; !address && tries < 8; tries++) {
  await settle();
  if (!address) await new Promise(done => setTimeout(done, 400));
}
if (!address) console.log(`No address yet: port ${DOOR} is not answering. This keeps trying.`);
console.log('Notes go to review/notes.md. Ctrl+C stops the server.');
setInterval(() => settle().catch(error => console.log(`Preview: ${error.message || error}`)), 1500);
