import { and, eq, isNull } from "drizzle-orm";
import { allowedOrgs, devAuthEnabled } from "@/server/env";
import { getDb, schema } from "@/server/db";
import { seal, unseal } from "@/server/crypto";

export interface GitHubProfile {
  id: string | number;
  login: string;
  name?: string | null;
  email?: string | null;
  avatar_url?: string | null;
}

export class GitHubOrgAccessError extends Error {
  constructor(message = "Sign-in is limited to active GitHub or Microsoft organization members") {
    super(message);
  }
}

const ORG_VERIFICATION_TTL_MS = 60_000;
const deniedMembershipCache = new Map<string, number>();

function githubHeaders(token: string): Headers {
  return new Headers({
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "promo-film-studio",
  });
}

export async function hasAllowedOrgMembership(
  token: string,
  organizations = allowedOrgs(),
): Promise<boolean> {
  // One org can refuse the check (SSO or an OAuth app policy answers 403) while another confirms
  // the user, so a failure only counts once no allowed org has said yes.
  let unverified = false;
  for (const organization of organizations) {
    let response: Response;
    try {
      response = await fetch(
        `https://api.github.com/user/memberships/orgs/${encodeURIComponent(organization)}`,
        { headers: githubHeaders(token), signal: AbortSignal.timeout(15_000) },
      );
    } catch {
      unverified = true;
      continue;
    }
    if (response.status === 404) {
      await response.body?.cancel();
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      unverified = true;
      continue;
    }
    const membership = (await response.json().catch(() => ({}))) as { state?: unknown };
    if (membership.state === "active") return true;
  }
  if (unverified) throw new GitHubOrgAccessError("GitHub could not verify organization membership");
  return false;
}

export async function hasCurrentOrgMembership(
  user: Pick<
    typeof schema.users.$inferSelect,
    "id" | "githubId" | "githubToken" | "orgVerifiedAt"
  >,
): Promise<boolean> {
  if (user.githubId.startsWith("dev:")) return devAuthEnabled();

  const now = Date.now();
  if ((deniedMembershipCache.get(user.id) ?? 0) > now) return false;
  if (!user.githubToken) {
    deniedMembershipCache.set(user.id, now + ORG_VERIFICATION_TTL_MS);
    await revokeUserTokens(user.id, new Date(now));
    return false;
  }
  if (
    user.orgVerifiedAt &&
    now - user.orgVerifiedAt.getTime() < ORG_VERIFICATION_TTL_MS
  ) {
    return true;
  }

  let token: string;
  try {
    token = unseal(user.githubToken);
  } catch {
    throw new GitHubOrgAccessError("GitHub organization membership could not be verified");
  }
  const active = await hasAllowedOrgMembership(token);
  const db = await getDb();
  if (!active) {
    deniedMembershipCache.set(user.id, now + ORG_VERIFICATION_TTL_MS);
    await db
      .update(schema.users)
      .set({ orgVerifiedAt: null, updatedAt: new Date(now) })
      .where(eq(schema.users.id, user.id));
    await revokeUserTokens(user.id, new Date(now));
    return false;
  }

  deniedMembershipCache.delete(user.id);
  await db
    .update(schema.users)
    .set({ orgVerifiedAt: new Date(now), updatedAt: new Date(now) })
    .where(eq(schema.users.id, user.id));
  return true;
}

async function revokeUserTokens(userId: string, revokedAt: Date) {
  const db = await getDb();
  await db
    .update(schema.apiTokens)
    .set({ revokedAt })
    .where(
      and(
        eq(schema.apiTokens.userId, userId),
        isNull(schema.apiTokens.revokedAt),
      ),
    );
}

export async function reconcileGitHubUser(profile: GitHubProfile, token: string) {
  if (!(await hasAllowedOrgMembership(token))) throw new GitHubOrgAccessError();
  const login = String(profile.login).trim().toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9_-]{0,38})$/i.test(login)) {
    throw new Error("GitHub returned an invalid login");
  }
  const githubId = String(profile.id);
  const values = {
    githubId,
    login,
    name: profile.name ?? login,
    email: profile.email ?? null,
    image: profile.avatar_url ?? `https://avatars.githubusercontent.com/u/${githubId}`,
    githubToken: seal(token),
    orgVerifiedAt: new Date(),
    updatedAt: new Date(),
  };
  const db = await getDb();
  const [created] = await db
    .insert(schema.users)
    .values({ id: crypto.randomUUID(), ...values })
    .onConflictDoUpdate({
      target: schema.users.githubId,
      set: values,
    })
    .returning();
  return created;
}

export async function findUserById(userId: string) {
  const db = await getDb();
  const [user] = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, userId))
    .limit(1);
  return user ?? null;
}
