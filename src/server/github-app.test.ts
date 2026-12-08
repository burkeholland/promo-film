import { once } from "node:events";
import { generateKeyPairSync, createVerify } from "node:crypto";
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { seal } from "@/server/crypto";
import { closeDb, getDb, schema } from "@/server/db";
import { filmFolders, getRepository } from "@/server/github";
import { newProjectOptions } from "@/server/projects";
import { resetGitHubAppCache } from "@/server/github-app";
import { retireStoredGitHubTokens } from "@/server/github-tokens";
import { HttpError, type Actor } from "@/server/http";

// Studio reaches GitHub as its own App: it signs a JWT, trades it for an installation token, and
// checks each person's own access before showing them a private repo.
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

const actor = (login: string): Actor => ({
  id: login,
  login,
  name: null,
  image: null,
  agent: null,
  tokenId: null,
  scope: null,
  projectIds: null,
  siteRole: "creator",
});

function verifyJwt(header: string | undefined) {
  const jwt = header?.replace(/^Bearer /, "") ?? "";
  const [head, body, signature] = jwt.split(".");
  const verifier = createVerify("RSA-SHA256");
  verifier.update(`${head}.${body}`);
  if (!signature || !verifier.verify(publicKey, Buffer.from(signature, "base64url"))) return null;
  return JSON.parse(Buffer.from(body, "base64url").toString()) as {
    iss: string;
    iat: number;
    exp: number;
  };
}

describe("Studio's GitHub App", () => {
  let github: Server;
  let mints = 0;
  let liveToken = "inst-token-1";
  let lateInstalled = false;
  const permissions: Record<string, string> = {
    reader: "read",
    stranger: "none",
  };
  const revoked: string[] = [];

  beforeAll(async () => {
    github = createServer((request, response) => {
      const url = request.url ?? "";
      const auth = request.headers.authorization;
      const send = (status: number, value: unknown) =>
        response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
      if (url === "/applications/client-1/grant" && request.method === "DELETE") {
        if (auth !== `Basic ${Buffer.from("client-1:secret-1").toString("base64")}`) return send(401, {});
        let raw = "";
        request.on("data", (chunk) => (raw += chunk));
        request.on("end", () => {
          revoked.push((JSON.parse(raw) as { access_token: string }).access_token);
          response.writeHead(204).end();
        });
        return;
      }
      if (url === "/app") return verifyJwt(auth) ? send(200, { slug: "promo-studio" }) : send(401, {});
      if (url.endsWith("/installation")) {
        if (!verifyJwt(auth)) return send(401, {});
        return url.startsWith("/repos/acme/films/") ? send(200, { id: 42 }) : send(404, {});
      }
      if (url === "/app/installations/42") {
        return verifyJwt(auth) ? send(200, { id: 42, account: { login: "acme" } }) : send(401, {});
      }
      if (url === "/app/installations/42/access_tokens" && request.method === "POST") {
        const claims = verifyJwt(auth);
        if (!claims || claims.iss !== "123" || claims.exp - claims.iat > 600) return send(401, {});
        mints += 1;
        return send(201, {
          token: liveToken,
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        });
      }
      if (auth !== `token ${liveToken}` && auth !== `Bearer ${liveToken}`)
        return send(401, { message: "Bad credentials" });
      const permission = url.match(/^\/repos\/acme\/films\/collaborators\/([^/]+)\/permission/);
      if (permission) {
        const level = permissions[permission[1]];
        return level ? send(200, { permission: level }) : send(404, {});
      }
      if (url === "/repos/acme/films") {
        return send(200, {
          owner: { login: "acme" },
          name: "films",
          full_name: "acme/films",
          default_branch: "main",
          private: true,
        });
      }
      if (url.startsWith("/installation/repositories")) {
        const late = { name: "late", owner: { login: "acme" }, default_branch: "main", private: false };
        return send(200, {
          repositories: [
            {
              name: "films",
              owner: { login: "acme" },
              default_branch: "main",
              private: true,
            },
            ...(lateInstalled ? [late] : []),
          ],
        });
      }
      if (url === "/repos/acme/late") {
        return send(200, {
          owner: { login: "acme" },
          name: "late",
          full_name: "acme/late",
          default_branch: "main",
          private: false,
        });
      }
      if (url.startsWith("/repos/acme/films/git/trees/main")) {
        return send(200, {
          tree: [{ type: "blob", path: "secret-launch/film/edit.mjs" }],
        });
      }
      send(404, { message: "Not Found" });
    });
    github.listen(0, "127.0.0.1");
    await once(github, "listening");
    const address = github.address();
    if (!address || typeof address === "string") throw new Error("fake GitHub did not listen");
    delete process.env.GITHUB_MOCK;
    delete process.env.GITHUB_TOKEN;
    process.env.GITHUB_API_URL = `http://127.0.0.1:${address.port}`;
    process.env.GITHUB_APP_ID = "123";
    process.env.GITHUB_APP_PRIVATE_KEY = Buffer.from(pem).toString("base64");
  });

  beforeEach(() => {
    resetGitHubAppCache();
    mints = 0;
    liveToken = "inst-token-1";
    lateInstalled = false;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => github.close(() => resolve()));
    delete process.env.GITHUB_API_URL;
    delete process.env.GITHUB_APP_ID;
    delete process.env.GITHUB_APP_PRIVATE_KEY;
    await closeDb();
  });

  it("opens a private repo for someone who can see it, and reuses the token", async () => {
    await expect(getRepository(actor("reader"), "acme", "films")).resolves.toMatchObject({
      fullName: "acme/films",
      private: true,
    });
    await getRepository(actor("reader"), "acme", "films");
    expect(mints).toBe(1);
  });

  it("hides a private repo from someone without access on GitHub", async () => {
    await expect(getRepository(actor("stranger"), "acme", "films")).rejects.toMatchObject({ status: 404 });
    await expect(getRepository(actor("nobody"), "acme", "films")).rejects.toMatchObject({ status: 404 });
  });

  it("lists a private repo's film folders only to people who can see it", async () => {
    await expect(filmFolders(actor("reader"), "acme", "films", "main")).resolves.toEqual(["secret-launch"]);
    await expect(filmFolders(actor("stranger"), "acme", "films", "main")).rejects.toMatchObject({ status: 404 });
  });

  it("offers an org install's repos in New project only to people who can see them", async () => {
    const reader = await newProjectOptions(actor("reader"), 42);
    expect(reader.repos).toEqual([{ owner: "acme", name: "films" }]);
    expect(reader.suggestions.map((s) => s.repoPath)).toEqual(["secret-launch"]);
    expect(reader.installUrl).toBe("https://github.com/apps/promo-studio/installations/new");
    const stranger = await newProjectOptions(actor("stranger"), 42);
    expect(stranger.repos).toEqual([]);
    expect(stranger.suggestions).toEqual([]);
  });

  it("opens a repo as soon as someone installs the App on it and comes back", async () => {
    await expect(getRepository(actor("reader"), "acme", "late")).rejects.toMatchObject({ status: 404 });
    lateInstalled = true;
    await newProjectOptions(actor("reader"), 42);
    await expect(getRepository(actor("reader"), "acme", "late")).resolves.toMatchObject({ name: "late" });
  });

  it("says where to install the App when a repo doesn't have it", async () => {
    const error = await getRepository(actor("reader"), "acme", "other").catch((caught) => caught);
    expect(error).toBeInstanceOf(HttpError);
    expect(error.status).toBe(404);
    expect(error.details).toEqual({
      code: "github_app_not_installed",
      installUrl: "https://github.com/apps/promo-studio/installations/new",
    });
    expect(error.message).toContain("/apps/promo-studio/installations/new");
  });

  it("drops a token GitHub turns down and mints a fresh one next time", async () => {
    await getRepository(actor("reader"), "acme", "films");
    liveToken = "inst-token-2";
    await expect(getRepository(actor("reader"), "acme", "films")).rejects.toMatchObject({ status: 502 });
    await expect(getRepository(actor("reader"), "acme", "films")).resolves.toMatchObject({ name: "films" });
    expect(mints).toBe(2);
  });

  it("revokes the GitHub tokens Studio used to keep and forgets them", async () => {
    process.env.AUTH_GITHUB_ID = "client-1";
    process.env.AUTH_GITHUB_SECRET = "secret-1";
    const db = await getDb();
    await db.insert(schema.users).values([
      {
        id: "old-a",
        githubId: "gh-old-a",
        login: "old-a",
        githubToken: seal("gho_a"),
      },
      {
        id: "old-b",
        githubId: "gh-old-b",
        login: "old-b",
        githubToken: seal("gho_b"),
      },
    ]);
    await expect(retireStoredGitHubTokens()).resolves.toBe(2);
    expect(revoked.sort()).toEqual(["gho_a", "gho_b"]);
    const left = await db.select({ token: schema.users.githubToken }).from(schema.users);
    expect(left.every((row) => row.token === null)).toBe(true);
    await expect(retireStoredGitHubTokens()).resolves.toBe(0);
    delete process.env.AUTH_GITHUB_ID;
    delete process.env.AUTH_GITHUB_SECRET;
  });
});
