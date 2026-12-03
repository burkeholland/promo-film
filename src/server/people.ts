import { asc, eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import type { SiteRole } from "@/server/db/schema";
import { ensureStudioUser } from "@/server/github-users";
import { HttpError, type Actor } from "@/server/http";
import { effectiveSiteRole, isBootstrapAdmin } from "@/server/roles";

export interface StudioPerson {
  id: string;
  login: string;
  name: string | null;
  image: string | null;
  role: SiteRole;
  /** Set by the server's admin list, so it can't be changed here. */
  locked: boolean;
  signedIn: boolean;
}

function toPerson(user: typeof schema.users.$inferSelect): StudioPerson {
  return {
    id: user.id,
    login: user.login,
    name: user.name,
    image: user.image,
    role: effectiveSiteRole(user),
    locked: isBootstrapAdmin(user),
    signedIn: Boolean(user.lastSignInAt),
  };
}

export async function listStudioPeople(): Promise<StudioPerson[]> {
  const db = await getDb();
  const rows = await db.select().from(schema.users).orderBy(asc(schema.users.login));
  const rank: Record<SiteRole, number> = { admin: 0, creator: 1, member: 2 };
  return rows.map(toPerson).sort((a, b) => rank[a.role] - rank[b.role] || a.login.localeCompare(b.login));
}

/** Gives a GitHub person a studio role, adding them first if they haven't signed in yet. */
export async function addStudioPerson(admin: Actor, login: string, role: SiteRole) {
  const user = await ensureStudioUser(admin, login, role);
  if (user.siteRole === role) return toPerson(user);
  return setStudioRole(admin, user.id, role);
}

export async function setStudioRole(admin: Actor, userId: string, role: SiteRole) {
  if (userId === admin.id) throw new HttpError(400, "You can't change your own role");
  const db = await getDb();
  const [user] = await db.select().from(schema.users).where(eq(schema.users.id, userId)).limit(1);
  if (!user) throw new HttpError(404, "Person not found");
  if (isBootstrapAdmin(user)) {
    throw new HttpError(400, `${user.login} is an admin set by the server`);
  }
  const [updated] = await db
    .update(schema.users)
    .set({ siteRole: role, updatedAt: new Date() })
    .where(eq(schema.users.id, userId))
    .returning();
  return toPerson(updated);
}
