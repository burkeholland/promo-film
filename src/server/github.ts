import { existsSync } from "node:fs";
import path from "node:path";
import { Octokit } from "@octokit/rest";
import { eq } from "drizzle-orm";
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

/** The GitHub token used for a user's repository reads. */
export async function githubTokenFor(userId: string): Promise<string> {
  const db = await getDb();
  const [user] = await db
    .select({ token: schema.users.githubToken })
    .from(schema.users)
    .where(eq(schema.users.id, userId))
    .limit(1);
  if (user?.token) return unseal(user.token);
  // A shared server token is a local/test convenience only; production reads use the user's grant.
  if (process.env.GITHUB_TOKEN && env().NODE_ENV !== "production") return process.env.GITHUB_TOKEN;
  if (mockEnabled()) return "mock";
  throw new HttpError(409, "Connect this account with GitHub again to access the repository");
}

async function octokitFor(userId: string): Promise<Octokit> {
  return new Octokit({ auth: await githubTokenFor(userId), baseUrl: env().GITHUB_API_URL });
}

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
    if (status === 401 || status === 403 || status === 404) {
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
    if (status === 401 || status === 403 || status === 404) {
      throw new HttpError(404, "Repository branch not found or not accessible");
    }
    throw error;
  }
}

const allowedPreviewPath = (filePath: string) =>
  /^(?:film\/.+|lib\/[^/]+\.mjs|assets\/video\/.+|assets\/sounds\/.+)$/.test(filePath);

export function normalizePreviewPath(value: string): string {
  const clean = value.replaceAll("\\", "/").replace(/^\/+/, "");
  if (
    !clean ||
    clean.includes("\0") ||
    clean.split("/").some((part) => !part || part === "." || part === "..") ||
    !allowedPreviewPath(clean)
  ) {
    throw new HttpError(404, "File not found");
  }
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
  } catch {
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
  } catch {
    return null;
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
  } catch {
    return false;
  }
}
