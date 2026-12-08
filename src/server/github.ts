import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { Octokit } from "@octokit/rest";
import { env } from "@/server/env";
import { forgetToken, repoToken } from "@/server/github-app";
import { HttpError, type Actor } from "@/server/http";

export interface GitHubRepoSummary {
  owner: string;
  name: string;
  fullName: string;
  defaultBranch: string;
  private: boolean;
}

export interface GitHubRevision {
  sha: string;
  branch: string;
  message: string | null;
  author: string | null;
  committedAt: Date | null;
}

export const MOCK_ROOT = path.join(process.cwd(), "testdata", "mock-repo");
export const mockEnabled = () => process.env.GITHUB_MOCK === "1";

/** GitHub turned the App's token down (uninstalled, or the key changed). The next call mints a new one. */
function accessRevoked() {
  return new HttpError(502, "GitHub turned down Studio's access. Try again, or check its GitHub App.");
}

async function octokitFor(owner: string, repo: string): Promise<Octokit> {
  const token = await repoToken(owner, repo);
  const client = new Octokit({ auth: token, baseUrl: env().GITHUB_API_URL });
  client.hook.error("request", async (error) => {
    if ((error as { status?: number }).status === 401) {
      forgetToken(token);
      throw accessRevoked();
    }
    throw error;
  });
  return client;
}

const isRevoked = (error: unknown) => error instanceof HttpError && error.status === 502;

/**
 * The App can see the whole repo, so Studio checks the person's own GitHub access before acting
 * for them: "read" for a private repo, "write" to change it.
 */
export async function requireRepoAccess(
  actor: Actor,
  owner: string,
  repo: string,
  level: "read" | "write",
): Promise<void> {
  if (mockEnabled()) return;
  const client = await octokitFor(owner, repo);
  let permission = "none";
  try {
    const { data } = await client.repos.getCollaboratorPermissionLevel({ owner, repo, username: actor.login });
    permission = data.permission;
  } catch (error) {
    if (isRevoked(error)) throw error;
    const status = (error as { status?: number }).status;
    if (status !== 403 && status !== 404) throw error;
  }
  const allowed = level === "read" ? permission !== "none" : permission === "admin" || permission === "write";
  if (!allowed) {
    throw level === "read"
      ? new HttpError(404, "Repository not found or not accessible")
      : new HttpError(403, `Your GitHub account can't change ${owner}/${repo}`);
  }
}

/** The repo, if Studio's App can reach it and the person can see it on GitHub themselves. */
export async function getRepository(
  actor: Actor,
  owner: string,
  repo: string,
): Promise<GitHubRepoSummary> {
  if (mockEnabled()) {
    if (!existsSync(MOCK_ROOT)) throw new HttpError(404, "Mock repository not found");
    return {
      owner,
      name: repo,
      fullName: `${owner}/${repo}`,
      defaultBranch: "main",
      private: true,
    };
  }
  const client = await octokitFor(owner, repo);
  let summary: GitHubRepoSummary;
  try {
    const { data } = await client.repos.get({ owner, repo });
    summary = {
      owner: data.owner.login,
      name: data.name,
      fullName: data.full_name,
      defaultBranch: data.default_branch,
      private: data.private,
    };
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status === 403 || status === 404) {
      throw new HttpError(404, "Repository not found or not accessible");
    }
    throw error;
  }
  if (summary.private) await requireRepoAccess(actor, summary.owner, summary.name, "read");
  return summary;
}

export async function branchRevision(
  actor: Actor,
  owner: string,
  repo: string,
  branch: string,
): Promise<GitHubRevision> {
  if (mockEnabled()) {
    const sha =
      process.env.GITHUB_MOCK_SHA?.trim().toLowerCase() ??
      "1111111111111111111111111111111111111111";
    return {
      sha,
      branch,
      message: "Mock promo revision",
      author: "Promo Studio",
      committedAt: new Date("2026-01-01T00:00:00.000Z"),
    };
  }
  const client = await octokitFor(owner, repo);
  try {
    const { data } = await client.repos.getBranch({ owner, repo, branch });
    const commit = data.commit.commit;
    return {
      sha: data.commit.sha,
      branch,
      message: commit.message.split("\n", 1)[0] ?? null,
      author: commit.author?.name ?? data.commit.author?.login ?? null,
      committedAt: commit.author?.date ? new Date(commit.author.date) : null,
    };
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status === 403 || status === 404) {
      throw new HttpError(404, "Repository branch not found or not accessible");
    }
    throw error;
  }
}

const allowedPreviewPath = (filePath: string) =>
  /^(?:film\/.+|lib\/[^/]+\.mjs|assets\/video\/.+|assets\/sounds\/.+)$/.test(filePath);

/** A clean path relative to the project folder: no traversal, no empty parts. */
export function normalizeRepoPath(value: string): string {
  const clean = value.replaceAll("\\", "/").replace(/^\/+/, "");
  if (
    !clean ||
    clean.includes("\0") ||
    clean.split("/").some((part) => !part || part === "." || part === "..")
  ) {
    throw new HttpError(404, "File not found");
  }
  return clean;
}

export function normalizePreviewPath(value: string): string {
  const clean = normalizeRepoPath(value);
  if (!allowedPreviewPath(clean)) throw new HttpError(404, "File not found");
  return clean;
}

export function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

export const mimeFor = (filePath: string) => {
  const extension = path.extname(filePath).toLowerCase();
  return (
    {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".mjs": "text/javascript; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".gif": "image/gif",
      ".svg": "image/svg+xml",
      ".webp": "image/webp",
      ".woff2": "font/woff2",
      ".ttf": "font/ttf",
      ".mp4": "video/mp4",
      ".mov": "video/quicktime",
      ".m4a": "audio/mp4",
      ".mp3": "audio/mpeg",
      ".wav": "audio/wav",
    }[extension] ?? "application/octet-stream"
  );
};

export async function commitRevision(
  actor: Actor,
  project: { repoOwner: string | null; repoName: string | null; repoBranch: string | null },
  sha: string,
): Promise<GitHubRevision | null> {
  if (!/^[0-9a-f]{40}$/.test(sha)) return null;
  const branch = project.repoBranch ?? "main";
  if (mockEnabled()) {
    return { sha, branch, message: null, author: actor.name ?? actor.login, committedAt: new Date() };
  }
  if (!project.repoOwner || !project.repoName) return null;
  const client = await octokitFor(project.repoOwner, project.repoName);
  try {
    const { data } = await client.repos.getCommit({
      owner: project.repoOwner,
      repo: project.repoName,
      ref: sha,
    });
    return {
      sha: data.sha,
      branch,
      message: data.commit.message.split("\n", 1)[0] ?? null,
      author: data.commit.author?.name ?? data.author?.login ?? null,
      committedAt: data.commit.author?.date ? new Date(data.commit.author.date) : null,
    };
  } catch (error) {
    if (isRevoked(error)) throw error;
    return null;
  }
}

/** GitHub's compare API lists at most this many files; a full page may be missing some. */
const COMPARE_FILE_LIMIT = 300;

/**
 * Paths changed between two commits on a branch, including the old name of renamed files.
 * Null when GitHub can't give a complete answer (force push, too many files, API error), so
 * callers should treat the change as touching everything.
 */
export async function changedPaths(
  actor: Actor,
  owner: string,
  repo: string,
  base: string,
  head: string,
): Promise<string[] | null> {
  if (mockEnabled()) {
    const mocked = process.env.GITHUB_MOCK_CHANGED_PATHS;
    return mocked === undefined ? null : mocked.split(",").filter(Boolean);
  }
  try {
    const client = await octokitFor(owner, repo);
    const { data } = await client.repos.compareCommitsWithBasehead({
      owner,
      repo,
      basehead: `${base}...${head}`,
      per_page: 1,
    });
    if (data.status !== "ahead" && data.status !== "identical") return null;
    const files = data.files ?? [];
    if (files.length >= COMPARE_FILE_LIMIT) return null;
    return files.flatMap((file) =>
      file.previous_filename ? [file.filename, file.previous_filename] : [file.filename],
    );
  } catch (error) {
    if (isRevoked(error)) throw error;
    return null;
  }
}

/** The folder of every film/edit.mjs on a branch: "" for the top folder, else "videos/launch". */
export async function filmFolders(
  actor: Actor,
  owner: string,
  repo: string,
  branch: string,
): Promise<string[]> {
  const folderOf = (file: string) =>
    file === "film/edit.mjs" ? "" : file.endsWith("/film/edit.mjs") ? file.slice(0, -"/film/edit.mjs".length) : null;
  let files: string[];
  if (mockEnabled()) {
    const entries = await readdir(MOCK_ROOT, { recursive: true, withFileTypes: true }).catch(() => []);
    files = entries
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(MOCK_ROOT, path.join(entry.parentPath, entry.name)).replaceAll("\\", "/"));
  } else {
    // The App can read the whole repo; only list folders to people who can see it on GitHub.
    await getRepository(actor, owner, repo);
    const client = await octokitFor(owner, repo);
    try {
      const { data } = await client.git.getTree({ owner, repo, tree_sha: branch, recursive: "1" });
      files = data.tree.filter((item) => item.type === "blob" && item.path).map((item) => item.path!);
    } catch (error) {
      if (isRevoked(error)) throw error;
      return [];
    }
  }
  return files
    .map(folderOf)
    .filter((folder): folder is string => folder !== null && !folder.split("/").includes("node_modules"))
    .sort((a, b) => a.localeCompare(b));
}

/**
 * Deletes a folder from a branch in one commit. Refuses the top folder, and fails rather than
 * overwrite a branch that moved while the commit was being made.
 */
export async function removeRepoFolder(
  actor: Actor,
  project: { repoOwner: string; repoName: string; repoBranch: string; repoPath: string },
  message: string,
): Promise<string> {
  const folder = project.repoPath.replace(/^\/+|\/+$/g, "");
  if (!folder) throw new HttpError(400, "Studio won't remove the top folder of a repository");
  if (mockEnabled()) return "2".repeat(40);
  const { repoOwner: owner, repoName: repo, repoBranch: branch } = project;
  await requireRepoAccess(actor, owner, repo, "write");
  const client = await octokitFor(owner, repo);
  const denied = (error: unknown) => {
    if (isRevoked(error)) return error;
    const status = (error as { status?: number }).status;
    if (status === 403 || status === 404) {
      return new HttpError(403, `Your GitHub account can't change ${owner}/${repo}@${branch}`);
    }
    if (status === 409 || status === 422) {
      return new HttpError(409, `GitHub didn't accept the change to ${branch}. It may be protected, or it just changed. Try again.`);
    }
    return error;
  };
  try {
    const { data: ref } = await client.git.getRef({ owner, repo, ref: `heads/${branch}` });
    const head = ref.object.sha;
    const { data: commit } = await client.git.getCommit({ owner, repo, commit_sha: head });
    const { data: entries } = await client.git.getTree({ owner, repo, tree_sha: commit.tree.sha, recursive: "1" });
    if (entries.truncated) throw new HttpError(422, `${owner}/${repo} is too big to change from Studio`);
    const gone = entries.tree
      .filter((item) => (item.type === "blob" || item.type === "commit") && item.path?.startsWith(`${folder}/`))
      .map((item) => ({
        path: item.path!,
        mode: item.mode as "100644" | "100755" | "120000" | "160000",
        type: item.type as "blob" | "commit",
        sha: null,
      }));
    if (!gone.length) throw new HttpError(404, `There's no ${folder} folder on ${branch} to remove`);
    const { data: tree } = await client.git.createTree({ owner, repo, base_tree: commit.tree.sha, tree: gone });
    const { data: created } = await client.git.createCommit({ owner, repo, message, tree: tree.sha, parents: [head] });
    await client.git.updateRef({ owner, repo, ref: `heads/${branch}`, sha: created.sha, force: false });
    return created.sha;
  } catch (error) {
    if (error instanceof HttpError && !isRevoked(error)) throw error;
    throw denied(error);
  }
}

export async function commitExists(
  actor: Actor,
  project: { repoOwner: string | null; repoName: string | null },
  sha: string,
): Promise<boolean> {
  if (mockEnabled()) return /^[0-9a-f]{40}$/.test(sha);
  if (!project.repoOwner || !project.repoName) return false;
  if (!/^[0-9a-f]{40}$/.test(sha)) return false;
  const client = await octokitFor(project.repoOwner, project.repoName);
  try {
    await client.repos.getCommit({ owner: project.repoOwner, repo: project.repoName, ref: sha });
    return true;
  } catch (error) {
    if (isRevoked(error)) throw error;
    return false;
  }
}
