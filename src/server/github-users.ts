import { and, eq, ne } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import type { SiteRole } from "@/server/db/schema";
import { env } from "@/server/env";
import {
  forgetGitHubToken,
  githubCredentialFor,
  githubReauthError,
  mockEnabled,
} from "@/server/github";
import { HttpError, type Actor } from "@/server/http";

export interface GitHubPerson {
  githubId: string;
  login: string;
  name: string | null;
  image: string;
}

const LOGIN = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/i;
const SEARCH_TTL_MS = 5 * 60_000;
const SEARCH_CACHE_MAX = 300;
const searchCache = new Map<string, { expires: number; people: GitHubPerson[] }>();
/** After GitHub says slow down, each person waits it out here instead of asking again. */
const coolingDown = new Map<string, number>();

export function cleanLogin(value: string): string {
  return value.trim().replace(/^@/, "").toLowerCase();
}

export function isGitHubLogin(value: string): boolean {
  return LOGIN.test(value);
}

/** Dev and test servers have no GitHub, so a fixed cast stands in. Ids match local sign-ins. */
const MOCK_CAST: [string, string][] = [
  ["burke", "Burke Holland"],
  ["sara", "Sara Lin"],
  ["katie", "Katie Ryan"],
  ["james", "James Ortiz"],
  ["mona", "Mona Lisa"],
  ["octocat", "The Octocat"],
  ["priya", "Priya Shah"],
  ["diego", "Diego Ramos"],
  ["kate", "Kate Chen"],
  ["kathryn", "Kathryn Moss"],
];
const mockPerson = (login: string, name?: string | null): GitHubPerson => ({
  githubId: `dev:${login}`,
  login,
  name: name ?? login.charAt(0).toUpperCase() + login.slice(1),
  image: `https://avatars.githubusercontent.com/${login}`,
});

function rateLimited(seconds: number): HttpError {
  const wait = Math.max(1, Math.min(3600, Math.ceil(seconds)));
  return new HttpError(429, `GitHub asked us to slow down. Try again in ${wait} seconds.`, {
    retryAfter: wait,
  });
}

/** GitHub signals rate limits as 429, or as 403 with the remaining count at zero. */
function retryAfterSeconds(response: Response): number | null {
  const remaining = response.headers.get("x-ratelimit-remaining");
  const after = response.headers.get("retry-after");
  if (response.status !== 429 && !(response.status === 403 && (remaining === "0" || after))) {
    return null;
  }
  if (after && Number.isFinite(Number(after))) return Number(after);
  const reset = Number(response.headers.get("x-ratelimit-reset"));
  if (Number.isFinite(reset) && reset > 0) return reset - Date.now() / 1000;
  return 60;
}

async function githubGet(actor: Actor, pathAndQuery: string): Promise<Response> {
  const credential = await githubCredentialFor(actor.id);
  let response: Response;
  try {
    response = await fetch(`${env().GITHUB_API_URL}${pathAndQuery}`, {
      headers: {
        Authorization: `Bearer ${credential.token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "promo-film-studio",
      },
      signal: AbortSignal.timeout(8_000),
    });
  } catch {
    throw new HttpError(502, "GitHub isn't answering right now. Try again.");
  }
  if (response.status === 401) {
    await response.body?.cancel();
    await forgetGitHubToken(actor.id, credential);
    throw githubReauthError();
  }
  return response;
}

function checkCooldown(actor: Actor) {
  const until = coolingDown.get(actor.id) ?? 0;
  if (until > Date.now()) throw rateLimited((until - Date.now()) / 1000);
}

async function readOrThrow(actor: Actor, response: Response) {
  const wait = retryAfterSeconds(response);
  if (wait !== null) {
    await response.body?.cancel();
    coolingDown.set(actor.id, Date.now() + Math.max(1, wait) * 1000);
    throw rateLimited(wait);
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new HttpError(502, "GitHub couldn't search people right now. Try again.");
  }
  return response.json();
}

type GitHubUserJson = {
  id: number;
  login: string;
  name?: string | null;
  avatar_url?: string;
  type?: string;
};
const toPerson = (user: GitHubUserJson): GitHubPerson => ({
  githubId: String(user.id),
  login: user.login.toLowerCase(),
  name: user.name ?? null,
  image: user.avatar_url ?? `https://avatars.githubusercontent.com/u/${user.id}`,
});

/** One GitHub account by its exact login, or null when there is no such person. */
export async function lookupGitHubPerson(actor: Actor, login: string): Promise<GitHubPerson | null> {
  const clean = cleanLogin(login);
  if (!isGitHubLogin(clean)) return null;
  if (mockEnabled()) {
    const known = MOCK_CAST.find(([handle]) => handle === clean);
    return mockPerson(clean, known?.[1]);
  }
  checkCooldown(actor);
  const response = await githubGet(actor, `/users/${encodeURIComponent(clean)}`);
  if (response.status === 404) {
    await response.body?.cancel();
    return null;
  }
  const user = (await readOrThrow(actor, response)) as GitHubUserJson;
  return user.type && user.type !== "User" ? null : toPerson(user);
}

/** People whose login or name matches, with an exact login match first. */
export async function searchGitHubPeople(actor: Actor, query: string): Promise<GitHubPerson[]> {
  const clean = cleanLogin(query);
  if (!clean || clean.length > 64 || /[^a-z0-9 ._-]/i.test(clean)) return [];
  if (mockEnabled()) {
    if (clean === "rate-limit-test") throw rateLimited(30);
    const matches = MOCK_CAST.filter(
      ([login, name]) => login.startsWith(clean) || name.toLowerCase().includes(clean),
    ).map(([login, name]) => mockPerson(login, name));
    const exact = isGitHubLogin(clean) && !matches.some((person) => person.login === clean);
    return (exact ? [mockPerson(clean), ...matches] : matches).slice(0, 8);
  }

  const cached = searchCache.get(clean);
  if (cached && cached.expires > Date.now()) return cached.people;
  checkCooldown(actor);

  const [exact, found] = await Promise.allSettled([
    lookupGitHubPerson(actor, clean),
    githubGet(actor, `/search/users?q=${encodeURIComponent(`${clean} type:user`)}&per_page=8`).then(
      async (response) =>
        ((await readOrThrow(actor, response)) as { items?: GitHubUserJson[] }).items ?? [],
    ),
  ]);
  if (found.status === "rejected" && !(exact.status === "fulfilled" && exact.value)) {
    throw found.reason;
  }

  const people: GitHubPerson[] = [];
  if (exact.status === "fulfilled" && exact.value) people.push(exact.value);
  for (const user of found.status === "fulfilled" ? found.value : []) {
    if (user.type && user.type !== "User") continue;
    const person = toPerson(user);
    if (!people.some((item) => item.githubId === person.githubId)) people.push(person);
  }
  const result = people.slice(0, 8);
  // Only cache full answers, so a half-failed search is asked again next time.
  if (exact.status === "fulfilled" && found.status === "fulfilled") {
    if (searchCache.size >= SEARCH_CACHE_MAX) searchCache.delete(searchCache.keys().next().value!);
    searchCache.set(clean, { expires: Date.now() + SEARCH_TTL_MS, people: result });
  }
  return result;
}

/**
 * The studio account for a GitHub person, created ahead of their first sign-in so they can be
 * given a role or invited to a project now. Their first sign-in fills in the rest.
 */
export async function ensureStudioUser(
  actor: Actor,
  login: string,
  siteRole?: SiteRole,
): Promise<typeof schema.users.$inferSelect> {
  const clean = cleanLogin(login);
  if (!isGitHubLogin(clean)) throw new HttpError(400, "That isn't a GitHub login");
  const db = await getDb();
  const [byLogin] = await db.select().from(schema.users).where(eq(schema.users.login, clean)).limit(1);
  if (byLogin) return byLogin;

  const person = await lookupGitHubPerson(actor, clean);
  if (!person) throw new HttpError(404, `No GitHub account named ${clean}`);
  const [byId] = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.githubId, person.githubId))
    .limit(1);
  if (byId) {
    // They renamed on GitHub since we last saw them; keep their row and history.
    const [renamed] = await db
      .update(schema.users)
      .set({ login: person.login, image: person.image, updatedAt: new Date() })
      .where(and(eq(schema.users.id, byId.id), ne(schema.users.login, person.login)))
      .returning();
    return renamed ?? byId;
  }
  const [created] = await db
    .insert(schema.users)
    .values({
      id: crypto.randomUUID(),
      githubId: person.githubId,
      login: person.login,
      name: person.name ?? person.login,
      image: person.image,
      siteRole: siteRole ?? "member",
    })
    .onConflictDoNothing()
    .returning();
  if (created) return created;
  const [raced] = await db.select().from(schema.users).where(eq(schema.users.login, person.login)).limit(1);
  if (!raced) throw new HttpError(409, "Couldn't add that person. Try again.");
  return raced;
}
