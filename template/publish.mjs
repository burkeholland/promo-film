// Puts this video in Promo Studio, in one command, so the team can review it:
//
//   node publish.mjs                  push the video folder, make or reuse its studio project,
//                                     upload the recording, print the studio link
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
// What goes to Git is what Git would keep: the project's .gitignore decides, so build/ and
// assets/video/ stay out. The recording and other media under assets/video/ or assets/sounds/
// that Git skips (ignored, or too big for GitHub) go to the studio as project assets instead.
//
// Sign-in: the first run opens the studio in the browser and asks you to Allow. The key comes
// back sealed to this script and is saved in ~/.promo-studio/config.json, never in the project.
// PROMO_STUDIO_TOKEN (and PROMO_STUDIO_URL) in the environment win over the file, for CI.
// Needs git, and the GitHub CLI (gh) signed in to the account that owns the repo.
import { spawn, spawnSync } from 'node:child_process';
import {
  createDecipheriv, createHash, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes,
} from 'node:crypto';
import {
  closeSync, copyFileSync, createReadStream, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync,
  rmSync, rmdirSync, statSync, writeFileSync,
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
const GIT_LIMIT = 95 * 1024 * 1024; // GitHub refuses files over 100 MB
const ASSET_LIMIT = 250 * 1024 * 1024; // the studio's limit for assets and milestones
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
  return { out: result.stdout.trim(), status: result.status };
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
  if (data.code === 'github_reauth') fail(`${data.error} Open ${auth.studio}, sign out, sign in with GitHub, then run this again.`);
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

function prepareCache(owner, repo, branch) {
  const cache = join(HOME, 'repos', owner, repo);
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
  gh(['repo', 'create', `${owner}/${repo}`, '--private', '--add-readme', '--description', 'Promo videos, reviewed in Promo Studio']);
  return true;
}

// Mirrors the kept files into the cache's folder, commits and pushes. Returns the number of
// files that changed, 0 when the folder on GitHub already matches.
function pushFolder({ owner, repo, branch, folder, files }) {
  for (let attempt = 1; ; attempt++) {
    const cache = prepareCache(owner, repo, branch);
    const target = folder ? join(cache, ...folder.split('/')) : cache;
    const wanted = new Set(files);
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
      const from = join(here, ...file.split('/'));
      const to = join(target, ...file.split('/'));
      if (sameFile(from, to)) continue;
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(from, to);
    }
    removeEmptyDirs(target, cache);
    git(cache, ['add', '-A', '--', folder || '.']);
    const staged = git(cache, ['diff', '--cached', '--name-only', '-z']).out.split('\0').filter(Boolean);
    if (!staged.length) return 0;
    git(cache, ['commit', '--quiet', '-m', `Publish ${NAME}`]);
    const pushed = git(cache, ['push', '--quiet', 'origin', `HEAD:refs/heads/${branch}`], { ok: [0, 1] });
    if (pushed.status === 0) return staged.length;
    if (attempt === 2) fail(`Could not push to ${owner}/${repo} ${branch}. Someone else may be pushing; run it again.`);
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

// 1. Git: what the project's .gitignore keeps, minus anything too big for GitHub.
if (ensureRepo(owner, repo)) report.push(`Made the private repo ${owner}/${repo}`);
const { kept, ignored } = listFiles(join(prepareCache(owner, repo, branch), '.git'));
const tooBig = kept.filter(file => statSync(join(here, file)).size > GIT_LIMIT);
const misplaced = tooBig.filter(file => !ASSET_DIRS.some(dir => file.startsWith(dir)));
if (misplaced.length) fail(`Too big for GitHub; add to .gitignore or move under assets/video/:\n  ${misplaced.join('\n  ')}`);
const changed = pushFolder({ owner, repo, branch, folder, files: kept.filter(file => !tooBig.includes(file)) });
if (changed) report.push(`Pushed ${changed} changed file${changed === 1 ? '' : 's'}`);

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

// 3. Media Git skips: the recording and anything too big, as project assets.
const uploads = [...new Set([...ignored, ...tooBig])].filter(file => ASSET_DIRS.some(dir => file.startsWith(dir)));
const { assets } = await api('GET', `/api/projects/${project.id}/assets`);
for (const file of uploads.sort()) {
  const full = join(here, file);
  const size = statSync(full).size;
  if (!size) continue;
  if (size > ASSET_LIMIT) fail(`${file} is ${mb(size)}; the studio takes assets up to ${mb(ASSET_LIMIT)}`);
  const hash = await sha256(full);
  if (assets.some(asset => asset.path === file && asset.sha256 === hash)) continue;
  await api('PUT', `/api/projects/${project.id}/assets?path=${encodeURIComponent(file)}`, {
    body: readFileSync(full), headers: { 'content-type': 'application/octet-stream' },
  });
  report.push(`Uploaded ${file} (${mb(size)})`);
}

// 4. Optional: the finished cut as a milestone version.
if (options.milestone) {
  const file = join(here, 'build', `${NAME}.mp4`);
  if (!existsSync(file)) fail(`build/${NAME}.mp4 is missing. Run node deliver.mjs first.`);
  const size = statSync(file).size;
  if (size > ASSET_LIMIT) fail(`build/${NAME}.mp4 is ${mb(size)}; the studio takes milestones up to ${mb(ASSET_LIMIT)}`);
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
