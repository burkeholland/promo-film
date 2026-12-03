import { eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import { seal } from "@/server/crypto";

export interface GitHubProfile {
  id: string | number;
  login: string;
  name?: string | null;
  email?: string | null;
  avatar_url?: string | null;
}

export async function reconcileGitHubUser(profile: GitHubProfile, token: string) {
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
    lastSignInAt: new Date(),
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
