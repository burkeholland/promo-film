// Puts this video in Promo Studio, in one command, so the team can review it:
//
//   node publish.mjs                  push the video folder, recording included, make or reuse
//                                     its studio project, print the studio link
//   node publish.mjs --milestone      also upload build/<NAME>.mp4 as a milestone version
//   node publish.mjs --repo me/films --branch main --path launch
//                                     another repo, branch or folder (default: one private repo
//                                     for every video, <you>/promo-videos, folder <NAME>).
//                                     --path . is the top of the repo. It won't replace a folder
//                                     that holds anything but this video without --force
//   node publish.mjs --login          sign in again (a new key)
//
// It is safe to run again: each step checks first and does nothing when nothing changed.
//
// GitHub holds every source file: code, recordings, screenshots and sounds. What goes to Git
// is what the project's .gitignore keeps (so build/ stays out), plus everything under
// assets/video/ and assets/sounds/ even if an older .gitignore skips them. Files over 95 MB,
// which GitHub refuses, go through Git LFS. The studio stores only the rendered MP4.
//
// Sign-in: the first run opens the studio in the browser and asks you to Allow. The key comes
// back sealed to this script and is saved in ~/.promo-studio/config.json, never in the project.
// PROMO_STUDIO_TOKEN (and PROMO_STUDIO_URL) in the environment win over the file, for CI.
// Needs git (and Git LFS for files over 95 MB), and the GitHub CLI (gh) signed in to the
// account that owns the repo.
import { spawn, spawnSync } from 'node:child_process';
import {
  createDecipheriv, createHash, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes,
} from 'node:crypto';
import {
  closeSync, copyFileSync, createReadStream, existsSync, linkSync, mkdirSync, openSync, readFileSync, readSync,
  readdirSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { homedir, hostname, tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import * as edit from './film/edit.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const NAME = edit.NAME || 'promo';
const DEFAULT_STUDIO = 'https://studio.postrboard.com';
const SHARED_REPO = 'promo-videos';
const HOME = join(homedir(), '.promo-studio');
const CONFIG = join(HOME, 'config.json');
const GIT_LIMIT = 95 * 1024 * 1024; // GitHub refuses files over 100 MB; bigger ones use LFS
const MILESTONE_LIMIT = 250 * 1024 * 1024; // the studio's limit for milestones
const ASSET_DIRS = ['assets/video/', 'assets/sounds/'];

const { values: options } = parseArgs({
  options: {
    repo: { type: 'string' },
    branch: { type: 'string', default: 'main' },
    path: { type: 'string' },
    title: { type: 'string' },
    milestone: { type: 'boolean' },
    studio: { type: 'string' },
    login: { type: 'boolean' },
    force: { type: 'boolean' },
    'no-open': { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
});
if (options.help) {
  console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\nimport ')[0].replace(/^\/\/ ?/gm, ''));
  process.exit(0);
}

const mb = bytes => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const posix = value => value.split(sep).join('/');

// Other videos in a shared repo may keep big files in Git LFS. Leave them as small pointers in
// the shared clone instead of downloading every one on each clone and checkout.
process.env.GIT_LFS_SKIP_SMUDGE = '1';

function fail(text) {
  console.error(`\npublish: ${text}`);
  process.exit(1);
}

// Runs a program and returns what it printed. `ok` lists exit codes that are not failures.
function run(program, args, { cwd = here, env, ok = [0], input } = {}) {
  const result = spawnSync(program, args, {
    cwd, env: env ? { ...process.env, ...env } : process.env, encoding: 'utf8', input, windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) fail(`${program} is not installed or not on PATH (${result.error.message})`);
  if (!ok.includes(result.status)) {
    fail(`${program} ${args.join(' ')} failed:\n${(result.stderr || result.stdout).trim()}`);
  }
  return { out: result.stdout.trim(), err: (result.stderr || '').trim(), status: result.status };
}
const git = (cwd, args, extra) => run('git', args, { cwd, ...extra });
const gh = (args, extra) => run('gh', args, extra);

function cleanFolder(value) {
  const clean = posix(value).replace(/^\.?\/+|\/+$/g, '').replace(/^\.$/, '');
  if (clean.split('/').some(part => part === '..' || (clean && !part))) fail(`--path ${value} is not a folder name`);
  return clean;
}

async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

// ---------- Sign-in

function readConfig() {
  try { return JSON.parse(readFileSync(CONFIG, 'utf8')); } catch { return {}; }
}

function saveConfig(config) {
  mkdirSync(HOME, { recursive: true });
  writeFileSync(CONFIG, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
}

function openBrowser(url) {
  if (options['no-open']) return;
  const [program, args] = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(program, args, { detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref();
}

// Like `gh auth login`: listen on a loopback port, let the person Allow in the studio, and take
// back a key sealed to a one-time key pair that only this process holds.
async function signIn(studio) {
  const pair = generateKeyPairSync('x25519');
  const publicKey = pair.publicKey.export({ format: 'jwk' }).x;
  const state = randomBytes(24).toString('base64url');
  const device = (hostname().replace(/[^\p{L}\p{N} ._-]+/gu, '-').slice(0, 60)) || 'this computer';
  const server = createServer();
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const { port } = server.address();
  const url = `${studio}/cli?${new URLSearchParams({ publicKey, port: String(port), state, device })}`;
  console.log(`Sign in to Promo Studio. If no browser opens, go to:\n  ${url}`);
  openBrowser(url);
  try {
    const query = await new Promise((done, reject) => {
      const timer = setTimeout(() => reject(new Error('Sign-in timed out after 5 minutes')), 5 * 60 * 1000);
      server.on('request', (request, response) => {
        const found = new URL(request.url, `http://127.0.0.1:${port}`);
        if (found.pathname !== '/callback' || found.searchParams.get('state') !== state) {
          response.writeHead(404).end();
          return;
        }
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          .end('<!doctype html><title>Promo Studio</title><body style="font:16px system-ui;padding:40px">'
            + 'Done. You can close this tab and go back to your terminal.</body>');
        clearTimeout(timer);
        done(found.searchParams);
      });
    });
    if (query.get('error')) fail('Sign-in was cancelled');
    const peer = createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: query.get('epk') }, format: 'jwk' });
    const shared = diffieHellman({ privateKey: pair.privateKey, publicKey: peer });
    const key = Buffer.from(hkdfSync('sha256', shared, state, 'promo-studio-cli-login', 32));
    const sealed = Buffer.from(query.get('ct'), 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(query.get('iv'), 'base64url'));
    decipher.setAuthTag(sealed.subarray(-16));
    return Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]).toString('utf8');
  } finally {
    server.close();
  }
}

async function credentials() {
  const config = readConfig();
  const studio = (options.studio || process.env.PROMO_STUDIO_URL || config.studio || DEFAULT_STUDIO).replace(/\/+$/, '');
  if (process.env.PROMO_STUDIO_TOKEN && !options.login) return { studio, token: process.env.PROMO_STUDIO_TOKEN, saved: false };
  const saved = config.keys?.[studio];
  if (saved && !options.login) return { studio, token: saved, saved: true };
  const token = await signIn(studio);
  saveConfig({ ...config, studio, keys: { ...config.keys, [studio]: token } });
  console.log(`Saved the key in ${CONFIG}`);
  return { studio, token, saved: true };
}

// ---------- Studio API

let auth;
async function api(method, path, { json, body, headers = {}, retry = true } = {}) {
  const response = await fetch(`${auth.studio}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${auth.token}`,
      ...(json === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers,
    },
    body: json === undefined ? body : JSON.stringify(json),
  });
  if (response.status === 401 && retry && auth.saved) {
    console.log('The saved key no longer works.');
    options.login = true;
    auth = await credentials();
    return api(method, path, { json, body, headers, retry: false });
  }
  const data = await response.json().catch(() => ({}));
  if (data.code === 'github_app_not_installed') {
    fail(`Studio can't see ${owner}/${repo} yet. Add Studio's GitHub app to it at ${data.installUrl || auth.studio}`
      + ` (choose "Only select repositories" and pick ${repo}), then run this again.`);
  }
  if (!response.ok) fail(`${method} ${path}: ${data.error || response.statusText} (${response.status})`);
  return data;
}

// ---------- Files

// Every file Git would keep in this folder, by this folder's own .gitignore, plus the ones it
// ignores under the asset folders. Uses an empty throwaway index so nothing in the cache counts.
function listFiles(gitDir) {
  const index = join(tmpdir(), `publish-index-${process.pid}`);
  const env = { GIT_DIR: gitDir, GIT_WORK_TREE: here, GIT_INDEX_FILE: index };
  const list = args => git(here, ['ls-files', '-z', '--others', '--exclude-standard', '--exclude=node_modules/', ...args], { env })
    .out.split('\0').filter(Boolean);
  try {
    return { kept: list([]), ignored: list(['--ignored', '--', ...ASSET_DIRS]) };
  } finally {
    rmSync(index, { force: true });
  }
}

function walk(root, base = root, found = []) {
  if (!existsSync(root)) return found;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name === '.git' && root === base) continue;
    const full = join(root, entry.name);
    if (entry.isDirectory()) walk(full, base, found);
    else found.push(posix(relative(base, full)));
  }
  return found;
}

function removeEmptyDirs(root, keep = root) {
  if (!existsSync(root)) return;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name !== '.git') removeEmptyDirs(join(root, entry.name), keep);
  }
  if (root !== keep && !readdirSync(root).length) rmdirSync(root);
}

function sameFile(a, b) {
  if (!existsSync(b) || statSync(a).size !== statSync(b).size) return false;
  return readFileSync(a).equals(readFileSync(b));
}

// ---------- Repo

const cacheDir = (owner, repo) => join(HOME, 'repos', owner, repo);

// Every video publishing to the same repo shares one clone, so only one run may touch it at a
// time. The lock is a file made with O_EXCL; a lock left by a run that died is taken over.
const LOCK_WAIT = 10 * 60 * 1000;
const LOCK_STALE = 30 * 60 * 1000;
const alive = pid => {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
};
async function lockCache(owner, repo) {
  const file = `${cacheDir(owner, repo)}.lock`;
  mkdirSync(dirname(file), { recursive: true });
  const started = Date.now();
  let told = false;
  for (;;) {
    try {
      const fd = openSync(file, 'wx');
      writeFileSync(fd, JSON.stringify({ pid: process.pid, host: hostname(), at: new Date().toISOString(), video: NAME }));
      closeSync(fd);
      let held = true;
      const release = () => { if (held) { held = false; rmSync(file, { force: true }); } };
      process.once('exit', release);
      // Node skips 'exit' on Ctrl+C, which is when a lock is most often left behind.
      for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
        process.once(signal, () => { release(); process.exit(130); });
      }
      return release;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    let text = '';
    let holder = {};
    try { text = readFileSync(file, 'utf8'); holder = JSON.parse(text); } catch { /* being written, or just removed */ }
    let age = 0;
    try { age = Date.now() - statSync(file).mtimeMs; } catch { continue; }
    // The clone lives in this computer's home folder, so the holder is normally a process here.
    // A lock file nobody could read for a minute is a broken one.
    const dead = holder.pid
      ? (holder.host === hostname() ? !alive(holder.pid) : age > LOCK_STALE)
      : age > 60 * 1000;
    if (dead) {
      // Take it over by renaming, which only one waiting run can do. If what was moved isn't the
      // lock that was judged dead, another run took over first: put its lock back.
      const moved = `${file}.${process.pid}.stale`;
      try { renameSync(file, moved); } catch { continue; }
      let movedText = null;
      try { movedText = readFileSync(moved, 'utf8'); } catch { /* gone */ }
      if (movedText !== null && movedText !== text) {
        try { linkSync(moved, file); } catch { /* a newer lock is already there */ }
      }
      rmSync(moved, { force: true });
      continue;
    }
    if (Date.now() - started > LOCK_WAIT) {
      fail(`Another publish (${holder.video || 'unknown video'}, pid ${holder.pid || '?'}) has held ${file} for `
        + `${Math.round(age / 60000)} min. If it's not running, delete that file and run this again.`);
    }
    if (!told) {
      console.log(`Waiting for another publish to ${owner}/${repo}${holder.video ? ` (${holder.video})` : ''} to finish...`);
      told = true;
    }
    await new Promise(done => setTimeout(done, 500 + Math.random() * 500));
  }
}

// After a push, GitHub's branch must hold our commit. Fails loudly when it doesn't.
function confirmPushed(cache, branch, commit) {
  git(cache, ['fetch', '--quiet', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
  const landed = git(cache, ['merge-base', '--is-ancestor', commit, `origin/${branch}`], { ok: [0, 1] });
  if (landed.status !== 0) fail(`The push to ${branch} reported success, but GitHub's ${branch} doesn't have commit ${commit.slice(0, 7)}. Nothing was published; run it again.`);
}

function prepareCache(owner, repo, branch) {
  const cache = cacheDir(owner, repo);
  if (!existsSync(join(cache, '.git'))) {
    mkdirSync(dirname(cache), { recursive: true });
    gh(['repo', 'clone', `${owner}/${repo}`, cache, '--', '--quiet']);
  }
  git(cache, ['fetch', '--quiet', '--prune', 'origin']);
  const remote = git(cache, ['ls-remote', '--heads', 'origin', branch]).out;
  if (remote) {
    git(cache, ['checkout', '--quiet', '-B', branch, `origin/${branch}`]);
  } else {
    const base = git(cache, ['rev-parse', '--verify', '--quiet', 'origin/HEAD'], { ok: [0, 1] });
    if (base.status === 0) git(cache, ['checkout', '--quiet', '-B', branch, 'origin/HEAD']);
    else git(cache, ['checkout', '--quiet', '--orphan', branch]);
  }
  git(cache, ['reset', '--quiet', '--hard']);
  git(cache, ['clean', '--quiet', '-fdx']);
  return cache;
}

function ensureRepo(owner, repo) {
  const found = gh(['repo', 'view', `${owner}/${repo}`, '--json', 'name'], { ok: [0, 1] });
  if (found.status === 0) return false;
  const made = gh(['repo', 'create', `${owner}/${repo}`, '--private', '--add-readme', '--description', 'Promo videos, reviewed in Promo Studio'], { ok: [0, 1] });
  // Another publish may have made it a moment ago.
  if (made.status !== 0 && !/already exists/i.test(made.err)) fail(`gh repo create ${owner}/${repo} failed:\n${made.err || made.out}`);
  return made.status === 0;
}

// Files over GIT_LIMIT go to Git LFS. The folder's .gitattributes is the project's own, if it
// has one, plus a line per big file; patterns with a slash are relative to that folder.
const LFS_MARK = '# Added by publish.mjs: files over 95 MB, kept in Git LFS';
function lfsPattern(file) {
  return `/${file.replace(/[\\*?[\]!#]/g, ch => `\\${ch}`).replace(/\s/g, '[[:space:]]')}`;
}
function attributesFor(big) {
  const own = existsSync(join(here, '.gitattributes')) ? readFileSync(join(here, '.gitattributes'), 'utf8') : null;
  if (!big.length) return own;
  const lines = big.map(file => `${lfsPattern(file)} filter=lfs diff=lfs merge=lfs -text`);
  return `${own ? `${own.trimEnd()}\n\n` : ''}${LFS_MARK}\n${lines.join('\n')}\n`;
}

// Mirrors the wanted files into the cache's folder, commits and pushes. Returns the number of
// files that changed, 0 when the folder on GitHub already matches.
function pushFolder({ owner, repo, branch, folder, files, big }) {
  const attributes = attributesFor(big);
  for (let attempt = 1; ; attempt++) {
    const cache = prepareCache(owner, repo, branch);
    // Sets up LFS in this clone (its filters and the hook that uploads big files on push),
    // still without downloading other videos' files.
    if (big.length) git(cache, ['lfs', 'install', '--local', '--skip-smudge']);
    const target = folder ? join(cache, ...folder.split('/')) : cache;
    const wanted = new Set(files);
    if (attributes !== null) wanted.add('.gitattributes');
    const extra = walk(target).filter(file => !wanted.has(file));
    // Mirroring deletes what this video no longer has. Only do that where this video already
    // lives (its film/edit.mjs names the same NAME), unless --force says the rest can go.
    const existing = join(target, 'film', 'edit.mjs');
    const ours = existsSync(existing)
      && new RegExp(`\\bNAME\\s*=\\s*['"\`]${NAME.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"\`]`)
        .test(readFileSync(existing, 'utf8'));
    if (extra.length && !ours && !options.force) {
      fail(`${owner}/${repo}/${folder || ''} already has ${extra.length} file(s) that aren't this video, `
        + `like ${extra.slice(0, 3).join(', ')}. Pick another --path, or add --force to replace them.`);
    }
    for (const file of extra) rmSync(join(target, ...file.split('/')));
    for (const file of files) {
      if (file === '.gitattributes') continue;
      const from = join(here, ...file.split('/'));
      const to = join(target, ...file.split('/'));
      if (sameFile(from, to)) continue;
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(from, to);
    }
    if (attributes !== null) {
      const to = join(target, '.gitattributes');
      if (!existsSync(to) || readFileSync(to, 'utf8') !== attributes) {
        mkdirSync(target, { recursive: true });
        writeFileSync(to, attributes);
      }
    }
    removeEmptyDirs(target, cache);
    // The folder now holds exactly the wanted files, so -f only adds media an older
    // .gitignore (copied along with the video) would skip.
    git(cache, ['add', '-A', '-f', '--', folder || '.']);
    const staged = git(cache, ['diff', '--cached', '--name-only', '-z']).out.split('\0').filter(Boolean);
    if (!staged.length) return 0;
    git(cache, ['commit', '--quiet', '-m', `Publish ${NAME}`]);
    const commit = git(cache, ['rev-parse', 'HEAD']).out;
    const pushed = git(cache, ['push', '--quiet', 'origin', `HEAD:refs/heads/${branch}`], { ok: [0, 1] });
    if (pushed.status === 0) {
      confirmPushed(cache, branch, commit);
      return staged.length;
    }
    // Only a push that lost a race is worth another try; anything else (LFS quota, a file too
    // big, branch protection) is reported as is.
    if (!/\[rejected\]|non-fast-forward|fetch first|Updates were rejected|cannot lock ref/i.test(pushed.err)) {
      fail(`git push to ${owner}/${repo} ${branch} failed:\n${pushed.err || pushed.out}`);
    }
    if (attempt === 2) fail(`Someone else pushed to ${owner}/${repo} ${branch} twice while this ran. Run it again.`);
  }
}

// ---------- Main

if (!existsSync(join(here, 'film', 'edit.mjs'))) fail('Run this from a promo-film project folder (film/edit.mjs is missing).');
const login = options.repo ? null : gh(['api', 'user', '--jq', '.login']).out;
const [owner, repo] = (options.repo || `${login}/${SHARED_REPO}`).split('/');
if (!owner || !repo) fail(`--repo must look like owner/name, not ${options.repo}`);
const branch = options.branch;
const folder = cleanFolder(options.path ?? NAME);
const title = options.title || NAME.replace(/[-_]+/g, ' ').replace(/^./, c => c.toUpperCase());

auth = await credentials();
const me = (await api('GET', '/api/me')).user;
console.log(`Publishing ${NAME} as @${me.login} to ${owner}/${repo} ${branch}${folder ? `, folder ${folder}` : ''}`);
const report = [];

// 1. Git: what the project's .gitignore keeps, plus all media under assets/video and
// assets/sounds. Files too big for GitHub go through Git LFS.
if (ensureRepo(owner, repo)) report.push(`Made the private repo ${owner}/${repo}`);
const unlock = await lockCache(owner, repo);
const { kept, ignored } = listFiles(join(prepareCache(owner, repo, branch), '.git'));
const files = [...new Set([...kept, ...ignored])].sort();
const big = files.filter(file => statSync(join(here, file)).size > GIT_LIMIT);
if (big.length && spawnSync('git', ['lfs', 'version'], { windowsHide: true }).status !== 0) {
  fail(`These are over 95 MB, so they need Git LFS. Install it from https://git-lfs.com, then run this again:\n  ${big.join('\n  ')}`);
}
const changed = pushFolder({ owner, repo, branch, folder, files, big });
unlock();
if (changed) report.push(`Pushed ${changed} changed file${changed === 1 ? '' : 's'}`);
if (changed && big.length) report.push(`Kept in Git LFS: ${big.map(file => `${file} (${mb(statSync(join(here, file)).size)})`).join(', ')}`);

// 2. The studio project for this repo, branch and folder.
const same = (a, b) => (a || '').toLowerCase() === (b || '').toLowerCase();
const { projects } = await api('GET', '/api/projects');
let project = projects.find(item => item.kind === 'live' && same(item.repoOwner, owner) && same(item.repoName, repo)
  && item.repoBranch === branch && (item.repoPath || '') === folder);
if (!project) {
  ({ project } = await api('POST', '/api/projects', {
    json: { title, kind: 'live', repoOwner: owner, repoName: repo, repoBranch: branch, repoPath: folder },
  }));
  report.push(`Made the studio project "${project.title}"`);
} else if (changed) {
  const refreshed = await api('POST', `/api/projects/${project.id}/revisions`);
  if (refreshed.changed) report.push('Added a new version');
}

// 3. Optional: the finished cut as a milestone version, the one file the studio stores.
if (options.milestone) {
  const file = join(here, 'build', `${NAME}.mp4`);
  if (!existsSync(file)) fail(`build/${NAME}.mp4 is missing. Run node deliver.mjs first.`);
  const size = statSync(file).size;
  if (size > MILESTONE_LIMIT) fail(`build/${NAME}.mp4 is ${mb(size)}; the studio takes milestones up to ${mb(MILESTONE_LIMIT)}`);
  const stateFile = join(here, 'build', '.studio-publish.json');
  const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : {};
  const hash = await sha256(file);
  const name = `${NAME}.mp4`;
  const { project: snapshot } = await api('GET', `/api/projects/${project.id}`);
  const known = state[project.id]?.milestone === hash
    ? snapshot.cuts.some(cut => cut.id === state[project.id].cutId)
    : !state[project.id] && snapshot.cuts.some(cut => cut.name === name && cut.size === size);
  if (!known) {
    const started = await api('POST', `/api/projects/${project.id}/cuts`, {
      json: { revisionId: null, name, mime: 'video/mp4', size },
    });
    const fd = openSync(file, 'r');
    try {
      for (let index = 0; index < started.chunkCount; index++) {
        const length = Math.min(started.chunkSize, size - index * started.chunkSize);
        const chunk = Buffer.alloc(length);
        readSync(fd, chunk, 0, length, index * started.chunkSize);
        await api('PUT', `/api/projects/${project.id}/cuts/${started.uploadId}/parts/${index}`, {
          body: chunk, headers: { 'content-type': 'application/octet-stream' },
        });
        process.stdout.write(`\rUploading ${name}: ${Math.round(((index + 1) / started.chunkCount) * 100)}%`);
      }
    } finally {
      closeSync(fd);
    }
    process.stdout.write('\n');
    const { cut } = await api('POST', `/api/projects/${project.id}/cuts/${started.uploadId}/complete`);
    writeFileSync(stateFile, `${JSON.stringify({ ...state, [project.id]: { milestone: hash, cutId: cut.id } }, null, 2)}\n`);
    report.push(`Uploaded ${name} as a milestone (${mb(size)})`);
  }
}

console.log(report.length ? report.map(line => `- ${line}`).join('\n') : 'Up to date. Nothing changed.');
console.log(`Studio: ${auth.studio}/projects/${project.id}`);
