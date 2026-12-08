import { eq, isNotNull } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import { unseal } from "@/server/crypto";
import { env } from "@/server/env";

/**
 * Studio used to save each person's GitHub token, with the repo scope. It reaches GitHub through
 * its own App now, so this revokes those grants with GitHub and forgets the tokens. Safe to run on
 * every start: once the column is empty it does nothing.
 */
export async function retireStoredGitHubTokens(): Promise<number> {
  const db = await getDb();
  const rows = await db
    .select({ id: schema.users.id, token: schema.users.githubToken })
    .from(schema.users)
    .where(isNotNull(schema.users.githubToken));
  if (!rows.length) return 0;
  const { AUTH_GITHUB_ID: clientId, AUTH_GITHUB_SECRET: secret, GITHUB_API_URL } = env();
  for (const row of rows) {
    if (clientId && secret && row.token) {
      try {
        const response = await fetch(`${GITHUB_API_URL}/applications/${encodeURIComponent(clientId)}/grant`, {
          method: "DELETE",
          headers: {
            Accept: "application/vnd.github+json",
            Authorization: `Basic ${Buffer.from(`${clientId}:${secret}`).toString("base64")}`,
            "Content-Type": "application/json",
            "User-Agent": "promo-film-studio",
            "X-GitHub-Api-Version": "2022-11-28",
          },
          body: JSON.stringify({ access_token: unseal(row.token) }),
          signal: AbortSignal.timeout(10_000),
        });
        await response.body?.cancel();
        // 404 means GitHub already dropped it; anything else is worth a log line, not a retry.
        if (!response.ok && response.status !== 404) {
          console.warn(`[github] couldn't revoke an old grant for user ${row.id}: ${response.status}`);
        }
      } catch (error) {
        console.warn(`[github] couldn't revoke an old grant for user ${row.id}`, (error as Error).message);
      }
    }
    await db.update(schema.users).set({ githubToken: null }).where(eq(schema.users.id, row.id));
  }
  console.log(`[github] forgot ${rows.length} stored GitHub token(s)`);
  return rows.length;
}
