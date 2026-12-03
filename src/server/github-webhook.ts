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

export async function receivePush(payload: {
  ref?: string;
  repository?: { name?: string; owner?: { login?: string } };
}) {
  const repoOwner = payload.repository?.owner?.login?.toLowerCase();
  const repoName = payload.repository?.name?.toLowerCase();
  if (!repoOwner || !repoName || !payload.ref?.startsWith("refs/heads/")) {
    throw new HttpError(400, "Invalid GitHub push payload");
  }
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
      refreshed.push(await refreshProjectRevision(actor, project));
    } catch (error) {
      // One owner's lapsed GitHub grant must not stop the other projects on this branch.
      console.warn("[webhook] could not refresh project", project.id, (error as Error).message);
    }
  }
  return refreshed;
}
