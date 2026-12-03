import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { env } from "@/server/env";
import { getDb, schema } from "@/server/db";
import { HttpError, type Actor } from "@/server/http";
import { refreshProjectRevision } from "@/server/projects";

export function verifyWebhookSignature(bytes: Uint8Array, signature: string | null) {
  const secret = env().PROMO_GITHUB_WEBHOOK_SECRET;
  if (!secret) throw new HttpError(503, "GitHub webhooks are not configured");
  if (!signature?.startsWith("sha256=")) throw new HttpError(401, "Invalid webhook signature");
  const expected = createHmac("sha256", secret).update(bytes).digest();
  const actual = Buffer.from(signature.slice("sha256=".length), "hex");
  if (
    actual.byteLength !== expected.byteLength ||
    !timingSafeEqual(actual, expected)
  ) {
    throw new HttpError(401, "Invalid webhook signature");
  }
}

/** GitHub puts at most this many commits in a push payload. */
const PUSH_COMMIT_LIMIT = 20;
const ZERO_SHA = /^0{40}$/;

interface PushPayload {
  ref?: string;
  before?: string;
  after?: string;
  created?: boolean;
  deleted?: boolean;
  forced?: boolean;
  repository?: { name?: string; owner?: { login?: string } };
  commits?: Array<{ added?: string[]; modified?: string[]; removed?: string[] }>;
}

/**
 * Every path a push touched, from its commit list. Null when that list can't be trusted to be
 * complete: missing, at GitHub's commit cap, a new branch or a force push.
 */
export function pushedPaths(payload: PushPayload): string[] | null {
  const commits = payload.commits;
  if (!Array.isArray(commits) || !commits.length || commits.length >= PUSH_COMMIT_LIMIT) return null;
  if (payload.created || payload.forced || !payload.before || ZERO_SHA.test(payload.before)) {
    return null;
  }
  const paths = new Set<string>();
  for (const commit of commits) {
    for (const list of [commit.added, commit.modified, commit.removed]) {
      if (!Array.isArray(list)) return null;
      for (const item of list) paths.add(item);
    }
  }
  return [...paths];
}

export async function receivePush(payload: PushPayload) {
  const repoOwner = payload.repository?.owner?.login?.toLowerCase();
  const repoName = payload.repository?.name?.toLowerCase();
  if (!repoOwner || !repoName || !payload.ref?.startsWith("refs/heads/")) {
    throw new HttpError(400, "Invalid GitHub push payload");
  }
  // A deleted branch has nothing to preview.
  if (payload.deleted) return [];
  const after = payload.after?.toLowerCase();
  const push =
    after && /^[0-9a-f]{40}$/.test(after)
      ? { before: (payload.before ?? "").toLowerCase(), after, paths: pushedPaths(payload) }
      : undefined;
  const branch = payload.ref.slice("refs/heads/".length);
  const db = await getDb();
  const matches = await db
    .select({ project: schema.projects, owner: schema.users })
    .from(schema.projects)
    .innerJoin(schema.users, eq(schema.users.id, schema.projects.ownerId))
    .where(
      and(
        eq(schema.projects.kind, "live"),
        eq(schema.projects.repoOwner, repoOwner),
        eq(schema.projects.repoName, repoName),
        eq(schema.projects.repoBranch, branch),
      ),
    );
  const refreshed = [];
  for (const { project, owner } of matches) {
    const actor: Actor = {
      id: owner.id,
      login: owner.login,
      name: owner.name,
      image: owner.image,
      agent: "GitHub webhook",
      tokenId: null,
      scope: null,
      projectIds: null,
      siteRole: "member",
    };
    try {
      refreshed.push(await refreshProjectRevision(actor, project, { onlyFolderChanges: true, push }));
    } catch (error) {
      // One owner's lapsed GitHub grant must not stop the other projects on this branch.
      console.warn("[webhook] could not refresh project", project.id, (error as Error).message);
    }
  }
  return refreshed;
}
