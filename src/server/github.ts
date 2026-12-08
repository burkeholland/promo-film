import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { Octokit } from "@octokit/rest";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import { unseal } from "@/server/crypto";
import { env } from "@/server/env";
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

/** Error code clients can match to send the person back through GitHub sign-in. */
export const GITHUB_REAUTH = "github_reauth";

/**
 * GitHub no longer accepts the saved sign-in (revoked, or never saved). 409 rather than 401 so
 * API clients don't mistake it for a bad Promo Studio key.
 */
export function githubReauthError(whose: "self" | "owner" = "self") {
  return new HttpError(
    409,
    whose === "self"
      ? "Your GitHub sign-in has expired. Sign out of Promo Studio and sign in with GitHub again."
      : "The project owner's GitHub sign-in has expired. They need to sign out of Promo Studio and sign in again.",
    { code: GITHUB_REAUTH },
  );
}

export interface GitHubCredential {
  token: string;
  /** The stored sealed value, so a rejected token can be cleared without racing a new sign-in. */
  sealed: string | null;
}

export async function githubCredentialFor(
  userId: string,
  whose: "self" | "owner" = "self",
): Promise<GitHubCredential> {
  const db = await getDb();
  const [user] = await db
    .select({ token: schema.users.githubToken })
    .from(schema.users)
    .where(eq(schema.users.id, userId))
    .limit(1);
  if (user?.token) return { token: unseal(user.token), sealed: user.token };
  // A shared server token is a local/test convenience only; production reads use the user's grant.
  if (process.env.GITHUB_TOKEN && env().NODE_ENV !== "production") {
    return { token: process.env.GITHUB_TOKEN, sealed: null };
  }
  if (mockEnabled()) return { token: "mock", sealed: null };
  throw githubReauthError(whose);
}

/** The GitHub token used for a user's repository reads. */
export async function githubTokenFor(userId: string): Promise<string> {
  return (await githubCredentialFor(userId)).token;
}

/** Whether this user has a GitHub sign-in the studio can use. */
export async function hasGitHubToken(userId: string): Promise<boolean> {
  if (mockEnabled()) return true;
  const db = await getDb();
  const [user] = await db
    .select({ token: schema.users.githubToken })
    .from(schema.users)
    .where(eq(schema.users.id, userId))
    .limit(1);
  return Boolean(user?.token);
}

/**
 * GitHub answered 401 Bad credentials, so the saved token is dead (revoked by the person, or
 * pushed out by GitHub's per-app token limit). Forget it so the UI can ask for a new sign-in,
 * but only if it is still the same token we tried.
 */
export async function forgetGitHubToken(userId: string, credential: GitHubCredential) {
  if (!credential.sealed) return;
  const db = await getDb();
  await db
    .update(schema.users)
    .set({ githubToken: null })
    .where(and(eq(schema.users.id, userId), eq(schema.users.githubToken, credential.sealed)));
  console.warn(`[github] stored token for user ${userId} was rejected; asking them to sign in again`);
}

async function octokitFor(userId: string, whose: "self" | "owner" = "self"): Promise<Octokit> {
  const credential = await githubCredentialFor(userId, whose);
  const client = new Octokit({ auth: credential.token, baseUrl: env().GITHUB_API_URL });
  client.hook.error("request", async (error) => {
    if ((error as { status?: number }).status === 401) {
      await forgetGitHubToken(userId, credential);
      throw githubReauthError(whose);
    }
    throw error;
  });
  return client;
}

const isReauth = (error: unknown) =>
  error instanceof HttpError && error.details?.code === GITHUB_REAUTH;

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
  const client = await octokitFor(actor.id);
  try {
    const { data } = await client.repos.get({ owner, repo });
    return {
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
  const client = await octokitFor(actor.id);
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
  const client = await octokitFor(actor.id);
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
    if (isReauth(error)) throw error;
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
    const client = await octokitFor(actor.id);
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
    if (isReauth(error)) throw error;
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
    const client = await octokitFor(actor.id);
    try {
      const { data } = await client.git.getTree({ owner, repo, tree_sha: branch, recursive: "1" });
      files = data.tree.filter((item) => item.type === "blob" && item.path).map((item) => item.path!);
    } catch (error) {
      if (isReauth(error)) throw error;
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
  const client = await octokitFor(actor.id);
  const denied = (error: unknown) => {
    if (isReauth(error)) return error;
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
    if (error instanceof HttpError && !isReauth(error)) throw error;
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
  const client = await octokitFor(actor.id);
  try {
    await client.repos.getCommit({ owner: project.repoOwner, repo: project.repoName, ref: sha });
    return true;
  } catch (error) {
    if (isReauth(error)) throw error;
    return false;
  }
}
