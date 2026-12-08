import { createPrivateKey, createSign, type KeyObject } from "node:crypto";
import { env } from "@/server/env";
import { HttpError } from "@/server/http";

/**
 * Studio reaches GitHub as its own GitHub App, installed only on the repos it works with. People
 * sign in with no OAuth scopes, so Studio never holds a person's GitHub token.
 */

const INSTALLATION_TTL_MS = 10 * 60_000;
const TOKEN_MARGIN_MS = 5 * 60_000;

const installations = new Map<string, { id: number | null; expires: number }>();
const tokens = new Map<number, { token: string; expires: number }>();
const minting = new Map<number, Promise<string>>();
let defaultInstallation: { id: number; expires: number } | null = null;
let appSlug: string | null = null;
let keyCache: { source: string; key: KeyObject } | null = null;

export const appConfigured = () => Boolean(env().GITHUB_APP_ID && env().GITHUB_APP_PRIVATE_KEY);

function privateKey(): KeyObject {
  const source = env().GITHUB_APP_PRIVATE_KEY!;
  if (keyCache?.source === source) return keyCache.key;
  const pem = source.includes("BEGIN")
    ? source.replace(/\\n/g, "\n")
    : Buffer.from(source, "base64").toString("utf8");
  const key = createPrivateKey(pem);
  keyCache = { source, key };
  return key;
}

const base64url = (value: string | Buffer) => Buffer.from(value).toString("base64url");

/** A short-lived JWT that proves Studio is the App. GitHub allows at most ten minutes. */
export function appJwt(now = Date.now()): string {
  const seconds = Math.floor(now / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({ iat: seconds - 60, exp: seconds + 9 * 60, iss: String(env().GITHUB_APP_ID) }),
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${payload}`);
  return `${header}.${payload}.${signer.sign(privateKey()).toString("base64url")}`;
}

async function appRequest(method: string, pathAndQuery: string): Promise<Response> {
  try {
    return await fetch(`${env().GITHUB_API_URL}${pathAndQuery}`, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${appJwt()}`,
        "User-Agent": "promo-film-studio",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new HttpError(502, "GitHub isn't answering right now. Try again.");
  }
}

/** Where people go to add Studio's App to another repo. */
export async function installUrl(): Promise<string | null> {
  if (!appConfigured()) return null;
  if (!appSlug) {
    const response = await appRequest("GET", "/app");
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    appSlug = ((await response.json()) as { slug?: string }).slug ?? null;
  }
  return appSlug ? `${env().GITHUB_WEB_URL}/apps/${appSlug}/installations/new` : null;
}

async function notInstalled(owner: string, repo: string): Promise<HttpError> {
  const link = await installUrl().catch(() => null);
  return new HttpError(
    404,
    `Studio can't see ${owner}/${repo} yet. Install Studio's GitHub app on it${link ? `: ${link}` : "."}`,
    { code: "github_app_not_installed", installUrl: link },
  );
}

async function installationFor(owner: string, repo: string): Promise<number> {
  const key = `${owner}/${repo}`.toLowerCase();
  const known = installations.get(key);
  if (known && known.expires > Date.now()) {
    if (known.id === null) throw await notInstalled(owner, repo);
    return known.id;
  }
  const response = await appRequest(
    "GET",
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/installation`,
  );
  if (response.status === 404) {
    await response.body?.cancel();
    // Short, so someone who installs the App and tries again isn't turned away.
    installations.set(key, { id: null, expires: Date.now() + 10_000 });
    throw await notInstalled(owner, repo);
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new HttpError(502, "GitHub didn't let Studio in. Check its GitHub App settings.");
  }
  const { id } = (await response.json()) as { id: number };
  installations.set(key, { id, expires: Date.now() + INSTALLATION_TTL_MS });
  return id;
}

async function mintToken(installation: number): Promise<string> {
  const held = tokens.get(installation);
  if (held && held.expires - TOKEN_MARGIN_MS > Date.now()) return held.token;
  let pending = minting.get(installation);
  if (!pending) {
    pending = (async () => {
      const response = await appRequest("POST", `/app/installations/${installation}/access_tokens`);
      if (!response.ok) {
        await response.body?.cancel();
        if ([401, 403, 404].includes(response.status)) forgetInstallation(installation);
        throw new HttpError(502, "GitHub didn't give Studio access. Check its GitHub App settings.");
      }
      const body = (await response.json()) as { token: string; expires_at: string };
      tokens.set(installation, { token: body.token, expires: new Date(body.expires_at).getTime() });
      return body.token;
    })().finally(() => minting.delete(installation));
    minting.set(installation, pending);
  }
  return pending;
}

function fallbackToken(): string {
  // A shared token is a local and test convenience only; production always uses the App.
  if (process.env.GITHUB_TOKEN && env().NODE_ENV !== "production") return process.env.GITHUB_TOKEN;
  if (process.env.GITHUB_MOCK === "1") return "mock";
  throw new HttpError(503, "Studio isn't connected to GitHub yet. Its GitHub App needs setting up.");
}

/** A token that can read (and, for removing a folder, write) one repository. */
export async function repoToken(owner: string, repo: string): Promise<string> {
  if (!appConfigured()) return fallbackToken();
  return mintToken(await installationFor(owner, repo));
}

/** A token for public GitHub data, like looking up people. Any installation will do. */
export async function publicToken(): Promise<string> {
  if (!appConfigured()) return fallbackToken();
  if (!defaultInstallation || defaultInstallation.expires < Date.now()) {
    const response = await appRequest("GET", "/app/installations?per_page=1");
    if (!response.ok) {
      await response.body?.cancel();
      throw new HttpError(502, "GitHub didn't let Studio in. Check its GitHub App settings.");
    }
    const [first] = (await response.json()) as Array<{ id: number }>;
    if (!first) throw new HttpError(503, "Studio's GitHub App isn't installed anywhere yet.");
    defaultInstallation = { id: first.id, expires: Date.now() + INSTALLATION_TTL_MS };
  }
  return mintToken(defaultInstallation.id);
}

/** The App was uninstalled or reinstalled: look the installation up again next time. */
function forgetInstallation(installation: number) {
  tokens.delete(installation);
  for (const [key, entry] of installations) {
    if (entry.id === installation) installations.delete(key);
  }
  if (defaultInstallation?.id === installation) defaultInstallation = null;
}

export interface InstalledRepo {
  owner: string;
  name: string;
  defaultBranch: string;
  private: boolean;
}

export interface Installation {
  id: number;
  account: string;
}

/** The App's install on someone's own account, if they made one. */
export async function accountInstallation(login: string): Promise<Installation | null> {
  if (!appConfigured()) return null;
  const response = await appRequest("GET", `/users/${encodeURIComponent(login)}/installation`);
  return readInstallation(response);
}

/** An install by its ID, like the one GitHub names when it sends someone back to Studio. */
export async function installationById(id: number): Promise<Installation | null> {
  if (!appConfigured()) return null;
  const response = await appRequest("GET", `/app/installations/${id}`);
  return readInstallation(response);
}

async function readInstallation(response: Response): Promise<Installation | null> {
  if (response.status === 404) {
    await response.body?.cancel();
    return null;
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new HttpError(502, "GitHub didn't let Studio in. Check its GitHub App settings.");
  }
  const body = (await response.json()) as {
    id: number;
    account?: { login?: string } | null;
  };
  return { id: body.id, account: body.account?.login ?? "" };
}

/** The repos someone picked when they installed the App (the first 100). */
export async function installationRepos(installation: number): Promise<InstalledRepo[]> {
  const token = await mintToken(installation);
  let response: Response;
  try {
    response = await fetch(`${env().GITHUB_API_URL}/installation/repositories?per_page=100`, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "User-Agent": "promo-film-studio",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new HttpError(502, "GitHub isn't answering right now. Try again.");
  }
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401) forgetInstallation(installation);
    throw new HttpError(502, "GitHub didn't list the App's repos. Try again.");
  }
  const body = (await response.json()) as {
    repositories: Array<{
      name: string;
      owner: { login: string };
      default_branch: string;
      private: boolean;
      pushed_at?: string | null;
    }>;
  };
  const expires = Date.now() + INSTALLATION_TTL_MS;
  for (const repo of body.repositories) {
    installations.set(`${repo.owner.login}/${repo.name}`.toLowerCase(), { id: installation, expires });
  }
  return [...body.repositories]
    .sort((a, b) => (b.pushed_at ?? "").localeCompare(a.pushed_at ?? ""))
    .map((repo) => ({
      owner: repo.owner.login,
      name: repo.name,
      defaultBranch: repo.default_branch,
      private: repo.private,
    }));
}

/** GitHub turned a token down (App uninstalled or key changed): ask again next time. */
export function forgetToken(token: string) {
  for (const [installation, entry] of tokens) {
    if (entry.token === token) tokens.delete(installation);
  }
  installations.clear();
  defaultInstallation = null;
}

/** Tests only. */
export function resetGitHubAppCache() {
  installations.clear();
  tokens.clear();
  minting.clear();
  defaultInstallation = null;
  appSlug = null;
  keyCache = null;
}
