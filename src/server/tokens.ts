import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/server/db";
import { tokenHash } from "@/server/crypto";
import { id, newApiToken } from "@/server/ids";
import { HttpError, type Actor } from "@/server/http";

export const tokenInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  scope: z.enum(["read", "comment", "full"]).default("full"),
  projectIds: z.array(z.string()).max(100).nullable().default(null),
  expiresInDays: z.number().int().min(1).max(365).nullable().default(90),
});

export async function listTokens(actor: Actor) {
  if (actor.tokenId) throw new HttpError(403, "Agent tokens cannot manage account keys");
  const db = await getDb();
  return db
    .select({
      id: schema.apiTokens.id,
      name: schema.apiTokens.name,
      scope: schema.apiTokens.scope,
      projectIds: schema.apiTokens.projectIds,
      expiresAt: schema.apiTokens.expiresAt,
      revokedAt: schema.apiTokens.revokedAt,
      lastUsedAt: schema.apiTokens.lastUsedAt,
      createdAt: schema.apiTokens.createdAt,
    })
    .from(schema.apiTokens)
    .where(eq(schema.apiTokens.userId, actor.id))
    .orderBy(desc(schema.apiTokens.createdAt));
}

export async function createToken(
  actor: Actor,
  input: z.infer<typeof tokenInputSchema>,
) {
  if (actor.tokenId) throw new HttpError(403, "Agent tokens cannot manage account keys");
  const db = await getDb();
  if (input.projectIds?.length) {
    const allowed = await db
      .select({ projectId: schema.projectMembers.projectId })
      .from(schema.projectMembers)
      .where(
        and(
          eq(schema.projectMembers.userId, actor.id),
          inArray(schema.projectMembers.projectId, input.projectIds),
        ),
      );
    if (allowed.length !== new Set(input.projectIds).size) {
      throw new HttpError(403, "Token project scope contains a project you cannot access");
    }
  }
  const token = newApiToken();
  const tokenId = id("tok");
  await db.insert(schema.apiTokens).values({
    id: tokenId,
    userId: actor.id,
    name: input.name,
    hash: tokenHash(token),
    scope: input.scope,
    projectIds: input.projectIds?.length ? input.projectIds : null,
    expiresAt: input.expiresInDays
      ? new Date(Date.now() + input.expiresInDays * 24 * 60 * 60 * 1000)
      : null,
  });
  return { id: tokenId, token, name: input.name, scope: input.scope };
}

export async function revokeToken(actor: Actor, tokenId: string) {
  if (actor.tokenId) throw new HttpError(403, "Agent tokens cannot manage account keys");
  const db = await getDb();
  const [token] = await db
    .update(schema.apiTokens)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(schema.apiTokens.id, tokenId),
        eq(schema.apiTokens.userId, actor.id),
        isNull(schema.apiTokens.revokedAt),
      ),
    )
    .returning();
  if (!token) throw new HttpError(404, "Token not found");
}
