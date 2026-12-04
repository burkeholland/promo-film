import { readFile } from "node:fs/promises";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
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
} from "@/server/github";
import { HttpError } from "@/server/http";
import { getVideoStorage, VideoStorageError } from "@/server/video-storage";

export interface ByteRange {
  start: number;
  end: number;
}

/** A file the preview can serve, whole or by byte range, without holding large media in memory. */
export interface PreviewSource {
  size: number;
  mime: string;
  etag: string;
  /** Git content at a commit SHA never changes; uploaded assets can be replaced. */
  immutable: boolean;
  origin: "git" | "lfs" | "asset";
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

const gitCache = new ByteCache(() => env().PROMO_REPO_CACHE_MB * 1024 * 1024);
const inflight = new Map<string, Promise<Uint8Array | null>>();
const lfsLinks = new Map<
  string,
  { href: string; header: Record<string, string>; expiresAt: number }
>();

export function clearRepoFileCache() {
  gitCache.clear();
  inflight.clear();
  lfsLinks.clear();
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

async function fetchGitBytes(
  project: PreviewProject,
  sha: string,
  fullPath: string,
): Promise<Uint8Array | null> {
  if (mockEnabled()) {
    // Test commits can override single files: testdata/mock-revisions/<sha>/<path>.
    const roots = [path.join(MOCK_ROOT, "..", "mock-revisions", sha), MOCK_ROOT];
    for (const root of roots) {
      const file = path.join(root, fullPath);
      if (!isInside(root, file)) return null;
      try {
        return new Uint8Array(await readFile(file));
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
  if (Number(response.headers.get("content-length") ?? 0) > MAX_RAW_FILE) {
    await response.body?.cancel();
    throw new HttpError(413, "Preview file is too large");
  }
  // arrayBuffer keeps binary files byte-for-byte (images, fonts, media).
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MAX_RAW_FILE) throw new HttpError(413, "Preview file is too large");
  return bytes;
}

async function gitBytes(project: PreviewProject, sha: string, fullPath: string) {
  const key = `${mockEnabled() ? "mock" : `${project.repoOwner}/${project.repoName}`.toLowerCase()}@${sha}:${fullPath}`;
  const cached = gitCache.get(key);
  if (cached) return cached;
  let pending = inflight.get(key);
  if (!pending) {
    pending = fetchGitBytes(project, sha, fullPath).finally(() => inflight.delete(key));
    inflight.set(key, pending);
  }
  const bytes = await pending;
  if (bytes) gitCache.set(key, bytes);
  return bytes;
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

async function assetSource(projectId: string, assetPath: string): Promise<PreviewSource | null> {
  const db = await getDb();
  const [asset] = await db
    .select()
    .from(schema.projectAssets)
    .where(
      and(eq(schema.projectAssets.projectId, projectId), eq(schema.projectAssets.path, assetPath)),
    )
    .limit(1);
  if (!asset) return null;
  return {
    size: asset.size,
    mime: asset.mime,
    etag: asset.sha256,
    immutable: false,
    origin: "asset",
    async open(range) {
      try {
        return await getVideoStorage().stream(asset.storageKey, range);
      } catch (error) {
        if (error instanceof VideoStorageError) throw new HttpError(503, error.message);
        throw error;
      }
    },
  };
}

/**
 * Resolves a preview path at a revision. Git content comes first (Git LFS pointers resolve to
 * their object); a path the revision does not have falls back to an uploaded project asset.
 */
export async function readPreviewSource(
  project: PreviewProject,
  revisionSha: string,
  filePath: string,
): Promise<PreviewSource> {
  const normalized = normalizePreviewPath(filePath);
  const fullPath = path.posix.join(project.repoPath.replaceAll("\\", "/"), normalized);
  const mime = mimeFor(fullPath);
  // An uploaded recording replaces whatever Git has at the same path (often a placeholder).
  if (/^assets\/(?:video|sounds)\//.test(normalized)) {
    const uploaded = await assetSource(project.id, normalized);
    if (uploaded) return uploaded;
  }
  const bytes = await gitBytes(project, revisionSha, fullPath);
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
