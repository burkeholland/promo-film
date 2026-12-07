// Renders one project's MP4 for Studio, the same way `node deliver.mjs` does on a laptop:
// render the films, compose them over the recording, write the captions. It talks to Studio
// only through the render's one-time token, because it runs the project's own scripts.
//
//   STUDIO_URL=https://studio.example RENDER_ID=render_x RENDER_TOKEN=pfr_x node worker/render.mjs
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, open, readFile, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';

const LOG_LIMIT = 16_000;
/** A script that prints nothing for this long has hung. render.mjs prints every 10 seconds. */
export const STALL_MS = 20 * 60_000;

// Where each step starts on the progress bar, roughly in proportion to the time it takes.
export const STEPS = {
  starting: 0,
  files: 0.03,
  films: 0.06,
  composing: 0.88,
  captions: 0.95,
  uploading: 0.96,
};

/** Parses render.mjs output into how much of the films are done (0-1) and which one is going. */
export function filmTracker(scenes) {
  const done = new Map(scenes.map(scene => [scene, 0]));
  return {
    line(text) {
      const match = /^(\S+): (?:frame (\d+)\/(\d+)|(up to date|wrote )|\d+ browsers ready)/.exec(text.trim());
      if (!match || !done.has(match[1])) return false;
      if (match[4]) done.set(match[1], 1);
      else if (match[2]) done.set(match[1], Math.min(1, Number(match[2]) / Math.max(1, Number(match[3]))));
      return true;
    },
    get value() {
      if (!scenes.length) return 1;
      return [...done.values()].reduce((sum, value) => sum + value, 0) / scenes.length;
    },
    get stage() {
      const finished = [...done.values()].filter(value => value >= 1).length;
      return `Rendering scene ${Math.min(scenes.length, finished + 1)} of ${scenes.length}`;
    },
  };
}

/** Progress inside a step with no output of its own: keeps moving, slower and slower, never past the end. */
export function easeTowards(from, to, elapsedMs, typicalMs) {
  return from + (to - from) * 0.9 * (1 - Math.exp(-elapsedMs / typicalMs));
}

/** The path inside root, or an error for anything that would land outside it. */
export function safePath(root, file) {
  const target = resolve(root, file);
  if (!target.startsWith(resolve(root) + sep)) throw new Error(`Refusing to write outside the project: ${file}`);
  return target;
}

const wait = ms => new Promise(done => setTimeout(done, ms));

/** Stops a script and everything it started (browsers, ffmpeg). */
function killTree(child) {
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true }).on('error', () => {});
    } else {
      process.kill(-child.pid, 'SIGKILL');
    }
  } catch {
    child.kill('SIGKILL');
  }
}

async function retry(work, attempts = 3) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      if (attempt >= attempts || (error.status && error.status < 500)) throw error;
      await wait(2000 * attempt);
    }
  }
}

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

export async function renderJob({ studioUrl, renderId, token, workers, stallMs = STALL_MS }) {
  const api = `${studioUrl.replace(/\/+$/, '')}/api/render-jobs/${encodeURIComponent(renderId)}`;
  const auth = { Authorization: `Bearer ${token}` };
  let log = '';
  let cancelled = false;
  const children = new Set();

  const note = text => {
    process.stdout.write(text);
    log = (log + text).slice(-LOG_LIMIT);
  };

  const call = body => retry(async () => {
    const response = await fetch(api, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw httpError(result.error || `Studio answered ${response.status}`, response.status);
    return result;
  });

  const cancel = reason => {
    if (cancelled) return;
    cancelled = true;
    note(`${reason}\n`);
    for (const child of children) killTree(child);
  };

  // Progress doubles as the heartbeat. Studio says when a render was stopped, so this one quits.
  let last = { stage: 'Starting', progress: 0 };
  let lastSent = 0;
  const progress = async (stage, value, force = false) => {
    last = { stage, progress: Math.min(1, Math.max(0, value)) };
    if (!force && Date.now() - lastSent < 3000) return;
    lastSent = Date.now();
    try {
      const result = await call({ action: 'progress', ...last, log });
      if (result.state && result.state !== 'running') cancel('Studio stopped this render.');
    } catch (error) {
      if (error.status === 401 || error.status === 409) cancel('Studio stopped this render.');
    }
  };

  const run = (cwd, args, onLine = () => {}) => new Promise((done, fail) => {
    if (cancelled) return fail(new Error('Stopped'));
    const env = { ...process.env };
    for (const name of ['RENDER_TOKEN', 'RENDER_ID', 'STUDIO_URL', 'IDENTITY_HEADER', 'IDENTITY_ENDPOINT', 'IDENTITY_SERVER_THUMBPRINT', 'MSI_ENDPOINT', 'MSI_SECRET']) delete env[name];
    // Its own process group, so a cancel also stops the browsers and ffmpeg it starts.
    const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
    children.add(child);
    let pending = '';
    let output = '';
    let heard = Date.now();
    let stalled = false;
    const watchdog = setInterval(() => {
      if (Date.now() - heard < stallMs) return;
      stalled = true;
      clearInterval(watchdog);
      killTree(child);
    }, Math.min(30_000, stallMs / 4));
    const take = data => {
      heard = Date.now();
      const text = String(data);
      note(text);
      output += text;
      pending += text;
      const lines = pending.split(/\r?\n|\r/);
      pending = lines.pop();
      for (const line of lines) onLine(line);
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('error', error => { clearInterval(watchdog); fail(error); });
    child.on('exit', code => {
      clearInterval(watchdog);
      children.delete(child);
      if (pending) onLine(pending);
      if (cancelled) fail(new Error('Stopped'));
      else if (stalled) fail(new Error(`The render stalled: nothing happened for ${Math.round(stallMs / 60_000)} minutes`));
      else if (code === 0) done(output);
      else fail(new Error(`node ${args.join(' ')} failed (exit ${code})`));
    });
  });

  const download = (url, target) => retry(async () => {
    const response = await fetch(url, { headers: auth, signal: AbortSignal.timeout(600_000) });
    if (!response.ok || !response.body) {
      throw httpError(`Couldn't fetch ${basename(target)} (${response.status})`, response.status);
    }
    await mkdir(dirname(target), { recursive: true });
    const handle = await open(target, 'w');
    await pipeline(Readable.fromWeb(response.body), handle.createWriteStream());
  });

  const eachLimit = async (items, limit, work) => {
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length && !cancelled) await work(items[next++]);
    }));
  };

  // Linux has no Windows fonts, and the kit's layout is measured against them.
  const installFonts = async () => {
    if (process.platform !== 'linux') return;
    const response = await fetch(`${api}/fonts`, { headers: auth, signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error(`Couldn't list fonts (${response.status})`);
    const { fonts = [] } = await response.json();
    if (!fonts.length) return;
    const folder = join(homedir(), '.local', 'share', 'fonts', 'promo-studio');
    await eachLimit(fonts, 6, name => download(`${api}/fonts?name=${encodeURIComponent(name)}`, safePath(folder, name)));
    await new Promise((done, fail) => {
      const child = spawn('fc-cache', ['-f'], { stdio: 'ignore' });
      child.on('error', fail);
      child.on('exit', code => (code === 0 ? done() : fail(new Error(`fc-cache failed (exit ${code})`))));
    });
    note(`Installed ${fonts.length} fonts\n`);
  };

  const upload = async (file, name) => {
    const { size } = await stat(file);
    const { chunkCount, chunkSize } = await call({ action: 'upload', name, size });
    const handle = await open(file, 'r');
    try {
      for (let index = 0; index < chunkCount && !cancelled; index += 1) {
        const length = Math.min(chunkSize, size - index * chunkSize);
        const bytes = Buffer.alloc(length);
        await handle.read(bytes, 0, length, index * chunkSize);
        await retry(async () => {
          const response = await fetch(`${api}/video/${index}`, {
            method: 'PUT',
            headers: { ...auth, 'Content-Type': 'application/octet-stream' },
            body: bytes,
            signal: AbortSignal.timeout(300_000),
          });
          if (response.ok) return void (await response.body?.cancel());
          const result = await response.json().catch(() => ({}));
          throw httpError(result.error || `Upload failed (${response.status})`, response.status);
        });
        await progress('Uploading the MP4', STEPS.uploading + (1 - STEPS.uploading) * ((index + 1) / chunkCount));
      }
    } finally {
      await handle.close();
    }
  };

  const heartbeat = setInterval(() => progress(last.stage, last.progress, true), 30_000);
  // Scripts run in their own process groups, so pass a stop signal on to them.
  let signalled = false;
  const onSignal = () => { signalled = true; cancel('The render machine was stopped.'); process.exitCode = 1; };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  const work = await mkdtemp(join(tmpdir(), 'promo-render-'));
  try {
    const job = await call({ action: 'start' });
    note(`Rendering ${job.title} at ${job.sha}\n`);
    await progress('Starting', STEPS.starting, true);
    await installFonts();
    const files = job.files ?? [];
    const total = files.reduce((sum, file) => sum + (file.size || 0), 0) || 1;
    let fetched = 0;
    await progress('Getting files', STEPS.files, true);
    await eachLimit(files, 6, async file => {
      await download(`${api}/files?path=${encodeURIComponent(file.path)}`, safePath(work, file.path));
      fetched += file.size || 0;
      await progress('Getting files', STEPS.files + (STEPS.films - STEPS.files) * (fetched / total));
    });
    if (cancelled) throw new Error('Stopped');
    note(`Fetched ${files.length} files\n`);

    for (const script of ['render.mjs', 'compose.mjs', join('film', 'edit.mjs')]) {
      await stat(join(work, script)).catch(() => { throw new Error(`The project has no ${script.replaceAll('\\', '/')}`); });
    }
    // The project's own code runs only in child processes. They get no token in their env, but
    // can still read this process's start-up env, so the token only ever covers this one render.
    const read = await run(work, [
      '--input-type=module',
      '-e',
      "const e = await import('./film/edit.mjs'); console.log('EDIT ' + JSON.stringify({ name: e.NAME, scenes: [...new Set((e.PARTS || []).filter(p => p.film).map(p => p.film))] }));",
    ]);
    const edit = JSON.parse(/^EDIT (.+)$/m.exec(read)?.[1] ?? '{}');
    const scenes = Array.isArray(edit.scenes) ? edit.scenes.map(String) : [];
    const films = filmTracker(scenes);
    const filmsAt = value => STEPS.films + (STEPS.composing - STEPS.films) * value;
    await progress(films.stage, filmsAt(0), true);
    await run(work, ['render.mjs', '--all', ...(workers ? ['--workers', String(workers)] : [])], line => {
      if (films.line(line)) progress(films.stage, filmsAt(films.value));
    });

    // compose.mjs prints nothing until it's done, so ease the bar along while it works.
    const composeStarted = Date.now();
    await progress('Mixing sound and video', STEPS.composing, true);
    const easing = setInterval(() => {
      progress('Mixing sound and video', easeTowards(STEPS.composing, STEPS.captions, Date.now() - composeStarted, 90_000));
    }, 5000);
    let composed;
    try {
      composed = await run(work, ['compose.mjs']);
    } finally {
      clearInterval(easing);
    }
    const wrote = /^Wrote (.+?\.mp4): /m.exec(composed);
    if (!wrote) throw new Error("compose.mjs didn't say which MP4 it wrote");
    const video = safePath(work, wrote[1]);

    await progress('Writing captions', STEPS.captions, true);
    let captions;
    try {
      await run(work, ['captions.mjs']);
      captions = await readFile(safePath(work, join('build', `${edit.name || 'promo'}.srt`)), 'utf8');
    } catch (error) {
      if (cancelled) throw error;
      note(`No captions: ${error.message}\n`);
    }

    await progress('Uploading the MP4', STEPS.uploading, true);
    await upload(video, basename(video));
    if (cancelled) throw new Error('Stopped');
    await call({ action: 'finish', captions, log });
    note('Done\n');
  } catch (error) {
    note(`\n${error.stack || error.message}\n`);
    if (!cancelled) {
      await call({ action: 'fail', error: error.message || 'The render failed', log }).catch(() => {});
    } else if (signalled) {
      // Studio didn't stop it, so tell it now. One quick try fits inside the stop grace period.
      await fetch(api, {
        method: 'POST',
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'fail', error: 'The render machine was stopped', log }),
        signal: AbortSignal.timeout(10_000),
      }).catch(() => {});
    }
    throw error;
  } finally {
    clearInterval(heartbeat);
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

const invoked = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (invoked) {
  const { STUDIO_URL, RENDER_ID, RENDER_TOKEN, RENDER_WORKERS } = process.env;
  if (!STUDIO_URL || !RENDER_ID || !RENDER_TOKEN) {
    console.error('STUDIO_URL, RENDER_ID and RENDER_TOKEN are required.');
    process.exit(2);
  }
  try {
    await renderJob({ studioUrl: STUDIO_URL, renderId: RENDER_ID, token: RENDER_TOKEN, workers: RENDER_WORKERS });
  } catch {
    process.exitCode = 1;
  }
}
