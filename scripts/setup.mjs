// Checks what the skill needs and installs anything missing.
//
//   node setup.mjs             check, and install what's missing
//   node setup.mjs --check     check only
//   node setup.mjs --dry-run   check, and print what it would install
//
// Needs: Node 22+, Microsoft Edge (or another Chromium browser), ffmpeg and ffprobe,
// Python 3.9+ with faster-whisper, numpy and matplotlib, Git and the GitHub CLI.
// Installs with winget on Windows, Homebrew on macOS, and apt or dnf on Linux.
// On Windows on Arm, the Python must be x64: faster-whisper has no Arm build.
// Exits 0 when everything is ready. The last line names the Python to run the tools with.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { arch, platform, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { findBrowser } from '../template/lib/edge.mjs';

const { values } = parseArgs({ options: { check: { type: 'boolean' }, 'dry-run': { type: 'boolean' } } });
const CHECK = values.check;
const DRY = values['dry-run'];
const SKILL = join(dirname(fileURLToPath(import.meta.url)), '..');
const OS = platform();
const WIN = OS === 'win32';
// Under x64 emulation Windows reports AMD64 in the environment, and children inherit it, so ask the registry.
const ARM_WINDOWS = WIN && (() => {
  const reg = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe');
  const { ok, out } = run(reg, ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment', '/v', 'PROCESSOR_ARCHITECTURE']);
  return ok ? /ARM64/i.test(out) : [process.env.PROCESSOR_ARCHITECTURE, process.env.PROCESSOR_ARCHITEW6432].includes('ARM64');
})();
const PACKAGES = ['faster-whisper', 'numpy', 'matplotlib'];
const IMPORTS = 'import faster_whisper, numpy, matplotlib';
const NEWEST_WITH_WHEELS = 13;

function run(program, args = [], options = {}) {
  const result = spawnSync(program, args, { encoding: 'utf8', windowsHide: true, ...options });
  return { ok: result.status === 0, out: `${result.stdout ?? ''}${result.stderr ?? ''}`.trim(), error: result.error };
}
const has = (program, args = ['--version']) => run(program, args).ok;

// winget and installers change PATH in the registry, not in this process.
function refreshPath() {
  if (!WIN) return;
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const { ok, out } = run(powershell, ['-NoProfile', '-Command',
    "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')"]);
  if (ok && out) process.env.PATH = `${out};${process.env.PATH}`;
}

function packageManager() {
  if (WIN) return has('winget') ? 'winget' : null;
  if (OS === 'darwin') return has('brew') ? 'brew' : null;
  if (has('apt-get')) return 'apt';
  if (has('dnf')) return 'dnf';
  return null;
}
const PM = packageManager();
const sudo = !WIN && process.getuid?.() !== 0 && has('sudo', ['-V']) ? ['sudo'] : [];
let aptUpdated = false;

// The shell that started this may predate an earlier install, so check against what Windows has now,
// and remember the PATH that shell has to tell it when it is out of date.
const INHERITED_PATH = process.env.PATH;
refreshPath();
const REFRESH = "$env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User') + ';' + $env:Path";
const withPath = (path) => ({ ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^path$/i.test(key))), Path: path });
const staleIn = (commands) => WIN && commands.some((command) =>
  run('where', [command]).ok && !run('where', [command], { env: withPath(INHERITED_PATH) }).ok);

/** Commands that install one thing with this system's package manager, or null when there is no way. */
function installCommands(what) {
  // Ubuntu's chromium is a snap, which can't read the profile the renderer makes, so use Chrome's own package.
  const chromeDeb = join(tmpdir(), 'google-chrome-stable_current_amd64.deb');
  const ids = {
    node: { winget: ['OpenJS.NodeJS.LTS'], brew: ['node'] },
    browser: {
      winget: ['Microsoft.Edge'], brew: ['--cask', 'microsoft-edge'],
      apt: arch() === 'x64' ? [chromeDeb] : ['chromium'], dnf: ['chromium'],
    },
    ffmpeg: { winget: ['Gyan.FFmpeg'], brew: ['ffmpeg'], apt: ['ffmpeg'], dnf: ['ffmpeg'] },
    python: {
      winget: ['Python.Python.3.12', ...(ARM_WINDOWS ? ['--architecture', 'x64'] : [])],
      brew: ['python@3.12'], apt: ['python3', 'python3-pip', 'python3-venv'], dnf: ['python3', 'python3-pip'],
    },
    git: { winget: ['Git.Git'], brew: ['git'], apt: ['git'], dnf: ['git'] },
    gh: { winget: ['GitHub.cli'], brew: ['gh'], apt: ['gh'], dnf: ['gh'] },
  }[what]?.[PM];
  if (!ids) return null;
  if (PM === 'winget') {
    const [id, ...rest] = ids;
    return [['winget', ['install', '-e', '--id', id, ...rest, '--silent', '--accept-source-agreements', '--accept-package-agreements']]];
  }
  if (PM === 'brew') return [['brew', ['install', ...ids]]];
  // -n: fail at once instead of waiting for a password nobody can type. sudo drops the environment, so pass it through env.
  const as = (args) => (sudo.length
    ? ['sudo', ['-n', 'env', 'DEBIAN_FRONTEND=noninteractive', ...args], {}, `sudo ${args.join(' ')}`]
    : [args[0], args.slice(1), { env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive' } }]);
  const commands = [];
  if (ids.includes(chromeDeb)) {
    commands.push(['curl', ['-fsSL', '-o', chromeDeb, 'https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb']]);
  }
  if (PM === 'apt' && !aptUpdated) commands.push(as(['apt-get', 'update']));
  commands.push(as([PM === 'apt' ? 'apt-get' : 'dnf', 'install', '-y', ...ids]));
  return commands;
}

let failedCommand = null;
/** Installs one thing. Returns true when the install commands ran cleanly. */
function install(what, label) {
  const commands = installCommands(what);
  failedCommand = null;
  if (!commands) return false;
  const lines = commands.map(([program, args, , shown]) => shown ?? [program, ...args].join(' '));
  // A password prompt fails the first sudo step, so the person needs that step and everything after it.
  const fail = (index) => { failedCommand = lines.slice(index).join(' && '); return false; };
  for (const [index, [program, args, options = {}]] of commands.entries()) {
    const line = lines[index];
    if (DRY) { console.log(`  would run: ${line}`); continue; }
    // The Edge cask runs a .pkg installer, which asks for an admin password.
    if (program === 'brew' && args.includes('--cask') && !run('sudo', ['-n', 'true']).ok) return fail(index);
    console.log(`  installing ${label}: ${line}`);
    const result = spawnSync(program, args, { stdio: 'inherit', windowsHide: true, ...options });
    if (args.includes('update') && result.status === 0) aptUpdated = true;
    // winget exits non-zero when the newest version is already there.
    if (result.status !== 0 && program !== 'winget') return fail(index);
  }
  refreshPath();
  return !DRY;
}

const results = [];
function report(name, ok, detail = '', fix = '') {
  results.push({ name, ok, fix });
  console.log(`${ok ? 'ok     ' : 'MISSING'}  ${name}${detail ? `  ${detail}` : ''}`);
}

/** Checks, installs when allowed and missing, then checks again. */
function need(name, what, check, fix) {
  let found = check();
  if (!found && !CHECK) {
    if (install(what, name)) found = check();
    else if (failedCommand) fix = `It may need your password. Run this yourself, then run setup again:\n    ${failedCommand}\n  Or: ${fix}`;
    else if (!DRY && !installCommands(what)) fix = `${fix} (no package manager found to install it)`;
  }
  report(name, Boolean(found), typeof found === 'string' ? found : '', fix);
  return found;
}

// Node: this script already runs on it, so only the version can be wrong.
const nodeMajor = Number(process.versions.node.split('.')[0]);
if (nodeMajor >= 22) report('Node', true, process.versions.node);
else {
  if (!CHECK) install('node', 'Node');
  report('Node', false, process.versions.node,
    'Install Node 22 or newer from https://nodejs.org, then open a new terminal and run this again.');
}

need('Browser', 'browser', () => findBrowser(),
  'Install Microsoft Edge, or set PROMO_FILM_BROWSER to another Chromium browser.');

need('ffmpeg', 'ffmpeg', () => has('ffmpeg', ['-version']) && has('ffprobe', ['-version']) && 'ffmpeg and ffprobe',
  'Install ffmpeg (with ffprobe) and put it on the PATH: https://ffmpeg.org/download.html');

// Python: every install that can run the tools, best first.
function pythons() {
  const paths = [];
  const venv = join(SKILL, '.venv', WIN ? 'Scripts/python.exe' : 'bin/python');
  if (existsSync(venv)) paths.push(venv);
  if (WIN) {
    const listed = run('py', ['--list-paths']);
    if (listed.ok) for (const line of listed.out.split(/\r?\n/)) {
      const match = /([A-Za-z]:\\.*python\.exe)\s*$/i.exec(line);
      if (match) paths.push(match[1]);
    }
    const where = run('where', ['python']);
    if (where.ok) paths.push(...where.out.split(/\r?\n/).filter((path) => !/WindowsApps/i.test(path)));
    const local = process.env.LOCALAPPDATA;
    if (local) paths.push(join(local, 'Programs', 'Python', 'Python312', 'python.exe'));
    if (process.env.ProgramFiles) paths.push(join(process.env.ProgramFiles, 'Python312', 'python.exe'));
  } else {
    paths.push('python3', 'python', 'python3.13', 'python3.12', 'python3.11', 'python3.10',
      '/opt/homebrew/bin/python3.12', '/usr/local/bin/python3.12');
  }
  const seen = new Set();
  const found = [];
  for (const path of paths.map((path) => path.trim()).filter(Boolean)) {
    if (seen.has(path.toLowerCase())) continue;
    seen.add(path.toLowerCase());
    // platform.machine() names the chip, not the build, under emulation; sysconfig names the build.
    const probe = run(path, ['-c', 'import sys, sysconfig; print(sys.version_info[0], sys.version_info[1], sysconfig.get_platform())']);
    if (!probe.ok) continue;
    const [major, minor, machine] = probe.out.split(/\s+/);
    if (Number(major) !== 3 || Number(minor) < 9) continue;
    if (ARM_WINDOWS && machine !== 'win-amd64') continue;
    found.push({ path, version: `${major}.${minor}`, machine, ready: run(path, ['-c', IMPORTS]).ok });
  }
  // Ready ones first, then the versions faster-whisper has wheels for, newest first.
  // A brand-new Python often has no wheels yet, and building them needs a compiler.
  const minor = (python) => Number(python.version.split('.')[1]);
  const wheels = (python) => Number(minor(python) <= NEWEST_WITH_WHEELS);
  return found.sort((a, b) => Number(b.ready) - Number(a.ready) || wheels(b) - wheels(a) || minor(b) - minor(a));
}

const pythonFix = ARM_WINDOWS
  ? 'Install an x64 Python 3.12 from https://www.python.org/downloads/windows/ (faster-whisper has no Arm build).'
  : 'Install Python 3.9 or newer from https://www.python.org/downloads/';
const python = need('Python', 'python', () => {
  const best = pythons()[0];
  return best && `${best.version} ${best.machine}  ${best.path}`;
}, pythonFix) ? pythons()[0] : null;

let toolsPython = python?.path;
if (!python) report('Python packages', false, '', 'Install Python first.');
else if (python.ready) report('Python packages', true, PACKAGES.join(', '));
else if (CHECK || DRY) {
  if (DRY) console.log(`  would run: ${python.path} -m pip install ${PACKAGES.join(' ')}`);
  report('Python packages', false, '', `${python.path} -m pip install ${PACKAGES.join(' ')}`);
} else {
  toolsPython = setUpPackages();
  const pipLine = `${python.path} -m pip install ${PACKAGES.join(' ')}`;
  report('Python packages', Boolean(toolsPython), toolsPython ? PACKAGES.join(', ') : '',
    failedCommand ? `It may need your password. Run this yourself, then run setup again:\n    ${failedCommand}\n  Or: ${pipLine}` : pipLine);
}

/** Tries each Python that has wheels; when none takes the packages, installs Python 3.12 and tries that. */
function setUpPackages() {
  const tried = new Set();
  const attempt = (candidates) => {
    for (const candidate of candidates) {
      if (tried.has(candidate.path.toLowerCase())) continue;
      tried.add(candidate.path.toLowerCase());
      const ready = installPackages(candidate.path);
      if (ready) return ready;
    }
    return null;
  };
  const withWheels = (candidate) => Number(candidate.version.split('.')[1]) <= NEWEST_WITH_WHEELS;
  return attempt(pythons().filter(withWheels))
    ?? (install('python', PM === 'winget' || PM === 'brew' ? 'Python 3.12' : 'Python') ? attempt(pythons().filter(withWheels)) : null)
    ?? attempt(pythons());
}

/** pip install into that Python; where the system Python is locked, into a venv in the skill folder. */
function installPackages(path) {
  const pip = (py) => {
    console.log(`  installing Python packages: ${py} -m pip install ${PACKAGES.join(' ')}`);
    let result = run(py, ['-m', 'pip', 'install', '--disable-pip-version-check', ...PACKAGES]);
    // Some company networks only reach package sites through the gh-detour proxy.
    if (!result.ok && !/externally-managed/i.test(result.out) && has('gh', ['detour', 'state'])) {
      result = run('gh', ['detour', 'run', '--', py, '-m', 'pip', 'install', '--disable-pip-version-check', ...PACKAGES]);
    }
    return result;
  };
  let result = pip(path);
  if (result.ok && run(path, ['-c', IMPORTS]).ok) return path;
  if (/externally-managed|No module named pip/i.test(result.out)) {
    const venvDir = join(SKILL, '.venv');
    console.log(`  this Python is managed by the system, so making ${venvDir}`);
    if (run(path, ['-m', 'venv', venvDir]).ok) {
      const venv = join(venvDir, WIN ? 'Scripts/python.exe' : 'bin/python');
      result = pip(venv);
      if (result.ok && run(venv, ['-c', IMPORTS]).ok) return venv;
    }
  }
  console.log(result.out.split(/\r?\n/).slice(-8).join('\n'));
  return null;
}

need('Git', 'git', () => has('git') && run('git', ['--version']).out.replace('git version ', ''),
  'Install Git: https://git-scm.com/downloads');

const gh = need('GitHub CLI', 'gh', () => has('gh') && (run('gh', ['auth', 'status']).ok ? 'signed in' : 'not signed in'),
  'Install the GitHub CLI: https://cli.github.com');
const signedIn = gh === 'signed in';

const missing = results.filter((result) => !result.ok);
console.log('');
if (gh && !signedIn) console.log('Note: run `gh auth login` before publishing to Studio.');
if (!WIN) console.log('Note: the GitHub Copilot app kit draws in Segoe UI, a Windows font. Without it, text in those screens uses a fallback font and measures a little differently.');
const stalePath = staleIn(['ffmpeg', 'ffprobe', 'git', 'gh']);
if (stalePath) console.log(`Note: new programs aren't on this terminal's PATH yet. Until it restarts, start each PowerShell command with:\n  ${REFRESH};`);
if (missing.length) {
  console.log(`${missing.length} missing:`);
  for (const { name, fix } of missing) console.log(`- ${name}: ${fix}`);
  process.exit(1);
}
console.log(`Ready. Run the Python tools with: ${/\s/.test(toolsPython) ? `"${toolsPython}"` : toolsPython}`);
