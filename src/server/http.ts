import { and, eq, gt, isNull, or } from "drizzle-orm";
import { devAuthEnabled, env } from "@/server/env";
import { getDb, schema } from "@/server/db";
import { tokenHash } from "@/server/crypto";
import type { ProjectRole, SiteRole, TokenScope } from "@/server/db/schema";
import {
  effectiveSiteRole,
  PROJECT_ACCESS_DENIED,
  projectRoleAllows,
  siteRoleAtLeast,
  type ProjectAccess,
} from "@/server/roles";

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export interface Actor {
  id: string;
  login: string;
  name: string | null;
  image: string | null;
  agent: string | null;
  tokenId: string | null;
  scope: TokenScope | null;
  projectIds: string[] | null;
  /** Studio-wide role: member, creator (can make projects) or admin (also manages people). */
  siteRole: SiteRole;
}

function tokenValue(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header?.toLowerCase().startsWith("bearer ")) return null;
  return header.slice(7).trim() || null;
}

/** Dev sign-in accounts (and their tokens) only work while dev sign-in is on. */
export function accountUsable(user: { githubId: string }): boolean {
  return !user.githubId.startsWith("dev:") || devAuthEnabled();
}

export async function resolveApiToken(token: string): Promise<Actor | null> {
  if (!token.startsWith("pfs_")) return null;
  const db = await getDb();
  const now = new Date();
  const [row] = await db
    .select({
      token: schema.apiTokens,
      user: schema.users,
    })
    .from(schema.apiTokens)
    .innerJoin(schema.users, eq(schema.users.id, schema.apiTokens.userId))
    .where(
      and(
        eq(schema.apiTokens.hash, tokenHash(token)),
        isNull(schema.apiTokens.revokedAt),
        or(isNull(schema.apiTokens.expiresAt), gt(schema.apiTokens.expiresAt, now)),
      ),
    )
    .limit(1);
  if (!row || !accountUsable(row.user)) return null;
  await db
    .update(schema.apiTokens)
    .set({ lastUsedAt: now })
    .where(eq(schema.apiTokens.id, row.token.id));
  return {
    id: row.user.id,
    login: row.user.login,
    name: row.user.name,
    image: row.user.image,
    agent: row.token.name,
    tokenId: row.token.id,
    scope: row.token.scope,
    projectIds: row.token.projectIds,
    siteRole: effectiveSiteRole(row.user),
  };
}

export async function currentActor(request?: Request): Promise<Actor | null> {
  if (request) {
    const token = tokenValue(request);
    if (token) return resolveApiToken(token);
  }
  const { auth } = await import("@/auth");
  const session = await auth();
  if (!session?.user?.id) return null;
  const db = await getDb();
  const [user] = await db
    .select({
      id: schema.users.id,
      login: schema.users.login,
      name: schema.users.name,
      image: schema.users.image,
      githubId: schema.users.githubId,
      siteRole: schema.users.siteRole,
    })
    .from(schema.users)
    .where(eq(schema.users.id, session.user.id))
    .limit(1);
  if (!user || !accountUsable(user)) return null;
  return {
    id: user.id,
    login: user.login,
    name: user.name,
    image: user.image,
    agent: null,
    tokenId: null,
    scope: null,
    projectIds: null,
    siteRole: effectiveSiteRole(user),
  };
}

export async function requireActor(request?: Request): Promise<Actor> {
  const actor = await currentActor(request);
  if (!actor) throw new HttpError(401, "Sign in required");
  return actor;
}

/** Admin pages and APIs need a signed-in person in a browser, never an agent key. */
export async function requireAdmin(request?: Request): Promise<Actor> {
  const actor = await requireActor(request);
  if (actor.tokenId) throw new HttpError(403, "Agent keys can't manage people");
  if (!siteRoleAtLeast(actor.siteRole, "admin")) throw new HttpError(403, "Only admins can manage people");
  return actor;
}

export async function requireProjectAccess(
  projectId: string,
  actor: Actor,
  minimum: ProjectAccess = "view",
) {
  if (actor.projectIds?.length && !actor.projectIds.includes(projectId)) {
    throw new HttpError(404, "Project not found");
  }
  if (actor.scope && !scopeSatisfies(actor.scope, minimum)) {
    throw new HttpError(403, `This token cannot ${minimum} projects`);
  }
  const db = await getDb();
  const [row] = await db
    .select({ project: schema.projects, memberRole: schema.projectMembers.role })
    .from(schema.projects)
    .leftJoin(
      schema.projectMembers,
      and(
        eq(schema.projectMembers.projectId, schema.projects.id),
        eq(schema.projectMembers.userId, actor.id),
      ),
    )
    .where(eq(schema.projects.id, projectId))
    .limit(1);
  if (!row || (row.project.ownerId !== actor.id && !row.memberRole)) {
    throw new HttpError(404, "Project not found");
  }
  const role: ProjectRole =
    row.project.ownerId === actor.id ? "owner" : (row.memberRole as ProjectRole);
  if (minimum !== "view" && !projectRoleAllows(role, minimum)) {
    throw new HttpError(403, PROJECT_ACCESS_DENIED[minimum]);
  }
  return { project: row.project, role };
}

/**
 * Who can play the video: members, plus anyone signed in to Studio in a browser while the
 * owner has "Anyone with the link" on. Link viewers get `role: null` and nothing but the video.
 */
export async function requireWatchAccess(
  projectId: string,
  actor: Actor,
): Promise<{ project: typeof schema.projects.$inferSelect; role: ProjectRole | null }> {
  try {
    return await requireProjectAccess(projectId, actor, "view");
  } catch (error) {
    if (!(error instanceof HttpError) || error.status !== 404 || actor.tokenId) throw error;
    const db = await getDb();
    const [project] = await db
      .select()
      .from(schema.projects)
      .where(eq(schema.projects.id, projectId))
      .limit(1);
    if (!project?.linkAccess) throw error;
    return { project, role: null };
  }
}

export async function requireRevision(projectId: string, revisionId: string) {
  const db = await getDb();
  const [revision] = await db
    .select()
    .from(schema.revisions)
    .where(and(eq(schema.revisions.id, revisionId), eq(schema.revisions.projectId, projectId)))
    .limit(1);
  if (!revision) throw new HttpError(404, "Revision not found");
  return revision;
}

const scopeRank: Record<TokenScope, number> = { read: 0, comment: 1, full: 2 };
export function scopeSatisfies(scope: TokenScope, minimum: ProjectAccess) {
  const required = minimum === "view" ? 0 : minimum === "comment" ? 1 : 2;
  return scopeRank[scope] >= required;
}

export function json(value: unknown, init?: ResponseInit): Response {
  return Response.json(value, init);
}

const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);

export function requireSameOriginMutation(request: Request) {
  if (safeMethods.has(request.method.toUpperCase()) || tokenValue(request)) return;
  const origin = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site")?.toLowerCase();
  const allowed = new URL(env().PROMO_STUDIO_URL).origin;
  if (fetchSite === "cross-site" || origin === "null" || (origin && origin !== allowed)) {
    throw new HttpError(403, "Cross-site browser mutations are not allowed");
  }
}

export function route<T extends unknown[]>(
  handler: (request: Request, ...context: T) => Promise<Response>,
) {
  return async (request: Request, ...context: T) => {
    try {
      requireSameOriginMutation(request);
      return await handler(request, ...context);
    } catch (error) {
      if (error instanceof HttpError) {
        return json(
          { error: error.message, ...(error.details ?? {}) },
          { status: error.status },
        );
      }
      if (error && typeof error === "object" && "issues" in error) {
        return json({ error: "Invalid request", issues: error.issues }, { status: 400 });
      }
      console.error("[http] unexpected error", error);
      return json({ error: "Unexpected error" }, { status: 500 });
    }
  };
}
