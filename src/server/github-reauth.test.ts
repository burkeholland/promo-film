import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seal } from "@/server/crypto";
import { closeDb, getDb, schema } from "@/server/db";
import { GITHUB_REAUTH, getRepository } from "@/server/github";
import { HttpError, type Actor } from "@/server/http";

// GitHub answers 401 for a revoked token and 404 for a repository the token can't see. Only the
// first should send the person back to sign in.
const GOOD = "good-token";
const actor = (id: string): Actor => ({
  id,
  login: id,
  name: null,
  image: null,
  agent: null,
  tokenId: null,
  scope: null,
  projectIds: null,
  siteRole: "creator",
});

describe("GitHub sign-in that stopped working", () => {
  let github: Server;

  beforeAll(async () => {
    github = createServer((request, response) => {
      if (request.headers.authorization !== `token ${GOOD}` && request.headers.authorization !== `Bearer ${GOOD}`) {
        response.writeHead(401, { "content-type": "application/json" }).end('{"message":"Bad credentials"}');
        return;
      }
      response.writeHead(404, { "content-type": "application/json" }).end('{"message":"Not Found"}');
    });
    github.listen(0, "127.0.0.1");
    await once(github, "listening");
    const address = github.address();
    if (!address || typeof address === "string") throw new Error("fake GitHub did not listen");
    delete process.env.GITHUB_MOCK;
    delete process.env.GITHUB_TOKEN;
    process.env.GITHUB_API_URL = `http://127.0.0.1:${address.port}`;
    const db = await getDb();
    await db.insert(schema.users).values([
      { id: "revoked", githubId: "gh-revoked", login: "revoked", githubToken: seal("dead-token") },
      { id: "fine", githubId: "gh-fine", login: "fine", githubToken: seal(GOOD) },
    ]);
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => github.close(() => resolve()));
    delete process.env.GITHUB_API_URL;
    await closeDb();
  });

  it("asks a person with a revoked token to sign in again and forgets the token", async () => {
    const error = await getRepository(actor("revoked"), "acme", "film").catch((caught) => caught);
    expect(error).toBeInstanceOf(HttpError);
    expect(error.status).toBe(409);
    expect(error.details).toEqual({ code: GITHUB_REAUTH });
    expect(error.message).toMatch(/sign in/i);

    const db = await getDb();
    const [user] = await db.select().from(schema.users).where(eq(schema.users.id, "revoked"));
    expect(user.githubToken).toBeNull();

    const again = await getRepository(actor("revoked"), "acme", "film").catch((caught) => caught);
    expect(again.details).toEqual({ code: GITHUB_REAUTH });
  });

  it("still reports a repository the token can't see as not found", async () => {
    const error = await getRepository(actor("fine"), "acme", "missing").catch((caught) => caught);
    expect(error).toBeInstanceOf(HttpError);
    expect(error.status).toBe(404);

    const db = await getDb();
    const [user] = await db.select().from(schema.users).where(eq(schema.users.id, "fine"));
    expect(user.githubToken).not.toBeNull();
  });
});
