import { randomBytes } from "node:crypto";
import { createWriteStream, rmSync } from "node:fs";
import { mkdir, open as openFile, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { env } from "@/server/env";
import {
  forgetGitHubToken,
  githubCredentialFor,
  githubReauthError,
  isInside,
  mimeFor,
  mockEnabled,
  MOCK_ROOT,
  normalizePreviewPath,
  normalizeRepoPath,
} from "@/server/github";
import { HttpError } from "@/server/http";

export interface ByteRange {
  start: number;
  end: number;
}

/** A file the preview can serve, whole or by byte range, without holding large media in memory. */
export interface PreviewSource {
  size: number;
  mime: string;
  etag: string;
  /** Git content at a commit SHA never changes. */
  immutable: boolean;
  origin: "git" | "lfs";
  open(range?: ByteRange): Promise<ReadableStream<Uint8Array>>;
}

interface PreviewProject {
  id: string;
  ownerId: string;
  repoOwner: string | null;
  repoName: string | null;
  repoPath: string;
}

// GitHub's contents API serves raw files up to 100 MB; anything larger in a repo is in Git LFS.
export const MAX_RAW_FILE = 100 * 1024 * 1024;
const LFS_POINTER_MAX = 1024;
const LFS_SPEC = "version https://git-lfs.github.com/spec/v1";

class ByteCache {
  private entries = new Map<string, Uint8Array>();
  private total = 0;

  constructor(private limit: () => number) {}

  get(key: string) {
    const value = this.entries.get(key);
    if (value) {
      this.entries.delete(key);
      this.entries.set(key, value);
    }
    return value;
  }

  set(key: string, value: Uint8Array) {
    const limit = this.limit();
    if (value.byteLength > limit / 4) return;
    this.delete(key);
    this.entries.set(key, value);
    this.total += value.byteLength;
    for (const [oldest, bytes] of this.entries) {
      if (this.total <= limit) break;
      this.entries.delete(oldest);
      this.total -= bytes.byteLength;
    }
  }

  delete(key: string) {
    const value = this.entries.get(key);
    if (!value) return;
    this.entries.delete(key);
    this.total -= value.byteLength;
  }

  clear() {
    this.entries.clear();
    this.total = 0;
  }
}

// Files this big (recordings, sounds) are kept on disk and read by range, not held in memory, so
// seeking a recording committed to Git doesn't download it from GitHub again.
export const SPILL_BYTES = 8 * 1024 * 1024;

interface DiskBlob {
  file: string;
  size: number;
}
type GitBlob = { bytes: Uint8Array } | DiskBlob;

class DiskCache {
  private entries = new Map<string, DiskBlob>();
  private total = 0;
  private folder: string | null = null;

  constructor(private limit: () => number) {}

  get dir() {
    if (!this.folder) {
      const folder = path.join(env().PROMO_REPO_DISK_CACHE_DIR || tmpdir(), `promo-studio-blobs-${process.pid}`);
      process.once("exit", () => rmSync(folder, { recursive: true, force: true }));
      this.folder = folder;
    }
    return this.folder;
  }

  newFile() {
    return path.join(this.dir, randomBytes(12).toString("hex"));
  }

  get(key: string) {
    const value = this.entries.get(key);
    if (value) {
      this.entries.delete(key);
      this.entries.set(key, value);
    }
    return value;
  }

  add(key: string, value: DiskBlob) {
    this.delete(key);
    this.entries.set(key, value);
    this.total += value.size;
    const limit = this.limit();
    for (const [oldest, entry] of this.entries) {
      // The newest entry stays even when it alone is over the limit.
      if (this.total <= limit || oldest === key) break;
      this.delete(oldest, entry);
    }
  }

  delete(key: string, value = this.entries.get(key)) {
    if (!value) return;
    this.entries.delete(key);
    this.total -= value.size;
    // A reader that already opened the file keeps reading it.
    void rm(value.file, { force: true }).catch(() => {});
  }

  clear() {
    for (const key of [...this.entries.keys()]) this.delete(key);
  }
}

const gitCache = new ByteCache(() => env().PROMO_REPO_CACHE_MB * 1024 * 1024);
const diskCache = new DiskCache(() => env().PROMO_REPO_DISK_CACHE_MB * 1024 * 1024);
const inflight = new Map<string, Promise<GitBlob | null>>();
const lfsLinks = new Map<
  string,
  { href: string; header: Record<string, string>; expiresAt: number }
>();

export function clearRepoFileCache() {
  gitCache.clear();
  diskCache.clear();
  inflight.clear();
  lfsLinks.clear();
}

async function spill(body: ReadableStream<Uint8Array> | Uint8Array): Promise<DiskBlob> {
  await mkdir(diskCache.dir, { recursive: true });
  const file = diskCache.newFile();
  let size = 0;
  try {
    if (body instanceof Uint8Array) {
      await writeFile(file, body);
      size = body.byteLength;
    } else {
      const counter = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          size += chunk.length;
          if (size > MAX_RAW_FILE) done(new HttpError(413, "Preview file is too large"));
          else done(null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(body as import("node:stream/web").ReadableStream), counter, createWriteStream(file));
    }
  } catch (error) {
    await rm(file, { force: true }).catch(() => {});
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, "GitHub file request failed");
  }
  return { file, size };
}

function bytesStream(bytes: Uint8Array, range?: ByteRange): ReadableStream<Uint8Array> {
  const slice = range ? bytes.subarray(range.start, range.end + 1) : bytes;
  return new ReadableStream({
    start(controller) {
      if (slice.byteLength) controller.enqueue(slice);
      controller.close();
    },
  });
}

export function parseLfsPointer(bytes: Uint8Array): { oid: string; size: number } | null {
  if (bytes.byteLength > LFS_POINTER_MAX) return null;
  const text = Buffer.from(bytes).toString("utf8");
  if (!text.startsWith(LFS_SPEC)) return null;
  const oid = /^oid sha256:([0-9a-f]{64})$/m.exec(text)?.[1];
  const size = Number(/^size (\d+)$/m.exec(text)?.[1]);
  if (!oid || !Number.isSafeInteger(size) || size < 0) return null;
  return { oid, size };
}

const encodePath = (value: string) => value.split("/").map(encodeURIComponent).join("/");

async function fetchGitBlob(
  project: PreviewProject,
  sha: string,
  fullPath: string,
): Promise<GitBlob | null> {
  if (mockEnabled()) {
    // Test commits can override single files: testdata/mock-revisions/<sha>/<path>.
    const roots = [path.join(MOCK_ROOT, "..", "mock-revisions", sha), MOCK_ROOT];
    for (const root of roots) {
      const file = path.join(root, fullPath);
      if (!isInside(root, file)) return null;
      try {
        return { bytes: new Uint8Array(await readFile(file)) };
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") continue;
        if (code === "EISDIR") return null;
        throw error;
      }
    }
    return null;
  }
  if (!project.repoOwner || !project.repoName) throw new HttpError(404, "Repository not linked");
  const credential = await githubCredentialFor(project.ownerId, "owner");
  const url = `${env().GITHUB_API_URL}/repos/${encodeURIComponent(project.repoOwner)}/${encodeURIComponent(project.repoName)}/contents/${encodePath(fullPath)}?ref=${encodeURIComponent(sha)}`;
  let response: Response;
  try {
    response = await fetch(url, {
      headers: {
        Accept: "application/vnd.github.raw",
        Authorization: `Bearer ${credential.token}`,
        "User-Agent": "promo-film-studio",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      signal: AbortSignal.timeout(120_000),
    });
  } catch {
    throw new HttpError(502, "GitHub is unavailable");
  }
  if (response.status === 404) {
    await response.body?.cancel();
    return null;
  }
  if (response.status === 401) {
    await response.body?.cancel();
    await forgetGitHubToken(project.ownerId, credential);
    throw githubReauthError("owner");
  }
  if (response.status === 403) {
    await response.body?.cancel();
    throw new HttpError(404, "File not found");
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new HttpError(502, "GitHub file request failed");
  }
  // A directory answers with a JSON listing rather than a file.
  if (/application\/json/i.test(response.headers.get("content-type") ?? "") && !/\.json$/i.test(fullPath)) {
    await response.body?.cancel();
    return null;
  }
  const length = Number(response.headers.get("content-length") ?? 0);
  if (length > MAX_RAW_FILE) {
    await response.body?.cancel();
    throw new HttpError(413, "Preview file is too large");
  }
  if (length >= SPILL_BYTES && response.body) return spill(response.body);
  // arrayBuffer keeps binary files byte-for-byte (images, fonts, media).
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MAX_RAW_FILE) throw new HttpError(413, "Preview file is too large");
  if (bytes.byteLength >= SPILL_BYTES) return spill(bytes);
  return { bytes };
}

async function gitBlob(project: PreviewProject, sha: string, fullPath: string): Promise<GitBlob | null> {
  const key = `${mockEnabled() ? "mock" : `${project.repoOwner}/${project.repoName}`.toLowerCase()}@${sha}:${fullPath}`;
  const cached = gitCache.get(key);
  if (cached) return { bytes: cached };
  const onDisk = diskCache.get(key);
  if (onDisk) return onDisk;
  let pending = inflight.get(key);
  if (!pending) {
    pending = fetchGitBlob(project, sha, fullPath)
      .then((blob) => {
        if (blob && "bytes" in blob) gitCache.set(key, blob.bytes);
        else if (blob) diskCache.add(key, blob);
        return blob;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, pending);
  }
  return pending;
}

async function lfsDownload(project: PreviewProject, oid: string, size: number) {
  const key = `${project.repoOwner}/${project.repoName}/${oid}`.toLowerCase();
  const cached = lfsLinks.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached;
  const credential = await githubCredentialFor(project.ownerId, "owner");
  let response: Response;
  try {
    response = await fetch(
      `${env().GITHUB_WEB_URL}/${encodeURIComponent(project.repoOwner!)}/${encodeURIComponent(project.repoName!)}.git/info/lfs/objects/batch`,
      {
        method: "POST",
        headers: {
          Accept: "application/vnd.git-lfs+json",
          "Content-Type": "application/vnd.git-lfs+json",
          Authorization: `Basic ${Buffer.from(`x-access-token:${credential.token}`).toString("base64")}`,
          "User-Agent": "promo-film-studio",
        },
        body: JSON.stringify({
          operation: "download",
          transfers: ["basic"],
          objects: [{ oid, size }],
        }),
        signal: AbortSignal.timeout(30_000),
      },
    );
  } catch {
    throw new HttpError(502, "Git LFS is unavailable");
  }
  if (response.status === 401) {
    await response.body?.cancel();
    await forgetGitHubToken(project.ownerId, credential);
    throw githubReauthError("owner");
  }
  if (response.status === 403 || response.status === 404) {
    await response.body?.cancel();
    throw new HttpError(404, "File not found");
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new HttpError(502, "Git LFS request failed");
  }
  const batch = (await response.json().catch(() => null)) as {
    objects?: Array<{
      oid: string;
      error?: { code: number };
      actions?: {
        download?: {
          href: string;
          header?: Record<string, string>;
          expires_in?: number;
          expires_at?: string;
        };
      };
    }>;
  } | null;
  const object = batch?.objects?.find((item) => item.oid === oid);
  const download = object?.actions?.download;
  if (!download?.href) throw new HttpError(404, "File not found");
  let href: URL;
  try {
    href = new URL(download.href);
  } catch {
    throw new HttpError(502, "Git LFS returned an invalid link");
  }
  if (href.protocol !== "https:" && !(env().NODE_ENV !== "production" && href.protocol === "http:")) {
    throw new HttpError(502, "Git LFS returned an insecure link");
  }
  const lifetime = download.expires_at
    ? new Date(download.expires_at).getTime() - Date.now()
    : (download.expires_in ?? 300) * 1000;
  const link = {
    href: href.toString(),
    header: download.header ?? {},
    expiresAt: Date.now() + Math.max(0, lifetime - 30_000),
  };
  lfsLinks.set(key, link);
  return link;
}

function lfsSource(
  project: PreviewProject,
  pointer: { oid: string; size: number },
  mime: string,
): PreviewSource {
  return {
    size: pointer.size,
    mime,
    etag: pointer.oid,
    immutable: true,
    origin: "lfs",
    async open(range) {
      const link = await lfsDownload(project, pointer.oid, pointer.size);
      let response: Response;
      // The timeout covers only the wait for headers: a long recording can take longer to stream.
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 60_000);
      try {
        response = await fetch(link.href, {
          headers: {
            ...link.header,
            ...(range ? { Range: `bytes=${range.start}-${range.end}` } : {}),
          },
          signal: controller.signal,
        });
      } catch {
        throw new HttpError(502, "Git LFS download failed");
      } finally {
        clearTimeout(timer);
      }
      if (!response.body || response.status !== (range ? 206 : 200)) {
        await response.body?.cancel();
        lfsLinks.delete(`${project.repoOwner}/${project.repoName}/${pointer.oid}`.toLowerCase());
        throw new HttpError(502, "Git LFS download failed");
      }
      return response.body;
    },
  };
}

/**
 * Every file in the project's folder at a commit, relative to that folder. The build folder is
 * left out: it is made by rendering, never read by it.
 */
export async function listRepoFiles(
  project: PreviewProject,
  sha: string,
): Promise<Array<{ path: string; size: number }>> {
  const folder = project.repoPath.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
  const keep = (file: string) => !file.startsWith("build/") && !file.split("/").includes(".git");
  if (mockEnabled()) {
    const found = new Map<string, number>();
    for (const root of [MOCK_ROOT, path.join(MOCK_ROOT, "..", "mock-revisions", sha)]) {
      const base = path.join(root, folder);
      if (base !== path.resolve(root) && !isInside(root, base)) continue;
      const entries = await readdir(base, { recursive: true, withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const full = path.join(entry.parentPath, entry.name);
        const relative = path.relative(base, full).replaceAll("\\", "/");
        if (keep(relative)) found.set(relative, (await stat(full)).size);
      }
    }
    return [...found].map(([file, size]) => ({ path: file, size })).sort((a, b) => a.path.localeCompare(b.path));
  }
  if (!project.repoOwner || !project.repoName) throw new HttpError(404, "Repository not linked");
  const credential = await githubCredentialFor(project.ownerId, "owner");
  const tree = folder ? `${sha}:${encodePath(folder)}` : sha;
  let response: Response;
  try {
    response = await fetch(
      `${env().GITHUB_API_URL}/repos/${encodeURIComponent(project.repoOwner)}/${encodeURIComponent(project.repoName)}/git/trees/${tree}?recursive=1`,
      {
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${credential.token}`,
          "User-Agent": "promo-film-studio",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        signal: AbortSignal.timeout(60_000),
      },
    );
  } catch {
    throw new HttpError(502, "GitHub is unavailable");
  }
  if (response.status === 401) {
    await response.body?.cancel();
    await forgetGitHubToken(project.ownerId, credential);
    throw githubReauthError("owner");
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new HttpError(response.status === 404 ? 404 : 502, "Couldn't list the project's files");
  }
  const body = (await response.json()) as {
    truncated?: boolean;
    tree?: Array<{ path: string; type: string; mode: string; size?: number }>;
  };
  if (body.truncated) throw new HttpError(422, "The project has too many files to render");
  return (body.tree ?? [])
    .filter((item) => item.type === "blob" && item.mode !== "120000" && keep(item.path))
    .map((item) => ({ path: item.path, size: item.size ?? 0 }));
}

/**
 * Resolves a preview path at a revision. GitHub is the only store for source files: content
 * comes from Git, and Git LFS pointers resolve to their object.
 */
export async function readPreviewSource(
  project: PreviewProject,
  revisionSha: string,
  filePath: string,
  { anyFile = false }: { anyFile?: boolean } = {},
): Promise<PreviewSource> {
  // Previews reach only the film and its media; a render needs the whole project folder.
  const normalized = anyFile ? normalizeRepoPath(filePath) : normalizePreviewPath(filePath);
  const fullPath = path.posix.join(project.repoPath.replaceAll("\\", "/"), normalized);
  const mime = mimeFor(fullPath);
  const blob = await gitBlob(project, revisionSha, fullPath);
  if (blob && "file" in blob) {
    return {
      size: blob.size,
      mime,
      etag: `${revisionSha}:${fullPath}`,
      immutable: true,
      origin: "git",
      async open(range) {
        let current: GitBlob | null = blob;
        for (let attempt = 0; attempt < 2 && current; attempt += 1) {
          if ("bytes" in current) return bytesStream(current.bytes, range);
          try {
            const handle = await openFile(current.file, "r");
            const stream = handle.createReadStream(range ? { start: range.start, end: range.end } : {});
            return Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            // Dropped from the disk cache since it was resolved: fetch it again.
            current = await gitBlob(project, revisionSha, fullPath);
          }
        }
        throw new HttpError(404, "File not found");
      },
    };
  }
  const bytes = blob?.bytes;
  if (bytes) {
    const pointer = parseLfsPointer(bytes);
    if (pointer && !mockEnabled()) return lfsSource(project, pointer, mime);
    if (!pointer) {
      return {
        size: bytes.byteLength,
        mime,
        etag: `${revisionSha}:${fullPath}`,
        immutable: true,
        origin: "git",
        open: async (range) => bytesStream(bytes, range),
      };
    }
  }
  throw new HttpError(404, "File not found");
}
