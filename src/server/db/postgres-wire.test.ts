import { createServer } from "node:net";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, getDb, schema } from "@/server/db";
import { listEvents } from "@/server/events";
import { createProject } from "@/server/projects";
import { createNote } from "@/server/review";
import type { Actor } from "@/server/http";

// Runs the production driver (node-postgres over the Postgres wire protocol) against PGlite served
// on a socket, so the migration lock, bigserial cursor and startup retry are tested without Docker.
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (!address || typeof address === "string") throw new Error("no port");
  return address.port;
}

describe("PostgreSQL wire path", () => {
  let pglite: PGlite;
  let socket: PGLiteSocketServer;
  let url = "";
  const owner: Actor = {
    id: "wire-owner",
    login: "wire-owner",
    name: null,
    image: null,
    agent: null,
    tokenId: null,
    scope: null,
    projectIds: null,
    siteRole: "creator",
  };

  beforeAll(async () => {
    process.env.GITHUB_MOCK = "1";
    pglite = await PGlite.create();
    const port = await freePort();
    socket = new PGLiteSocketServer({ db: pglite, port, host: "127.0.0.1", maxConnections: 4 });
    await socket.start();
    url = `postgres://postgres:postgres@127.0.0.1:${port}/postgres?sslmode=disable`;
    // A pool of one proves migrations run on the locked connection instead of waiting for another.
    process.env.DATABASE_POOL_MAX = "1";
  });

  afterAll(async () => {
    await closeDb();
    delete process.env.DATABASE_URL;
    delete process.env.DATABASE_POOL_MAX;
    await socket.stop();
    await pglite.close();
  });

  it("retries startup after the database was unreachable", async () => {
    process.env.DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${await freePort()}/postgres`;
    await expect(getDb()).rejects.toThrow();
    process.env.DATABASE_URL = url;
    const db = await getDb();
    const result = await db.execute(sql`select count(*)::int as n from drizzle.__drizzle_migrations`);
    expect(Number(result.rows[0].n)).toBeGreaterThanOrEqual(2);
  });

  it("is safe to migrate again on restart", async () => {
    await closeDb();
    const db = await getDb();
    await db.execute(sql`select 1`);
  });

  it("reuses the watch cursor with no repeats over the real driver", async () => {
    const db = await getDb();
    await db.insert(schema.users).values({ id: owner.id, githubId: "gh-wire", login: owner.login });
    const project = await createProject(owner, {
      title: "Wire",
      kind: "live",
      repoOwner: "github",
      repoName: "promo-film",
      repoBranch: "main",
    });
    const first = await listEvents(project.id, null);
    let cursor = String(first.at(-1)!.seq);
    const seen = new Set(first.map((event) => event.id));
    for (let round = 0; round < 3; round += 1) {
      await Promise.all(
        [0, 1, 2, 3].map((index) =>
          createNote(project.id, owner, {
            revisionId: project.activeRevisionId!,
            body: `round ${round} note ${index}`,
            cutTime: index,
            frame: index,
            scene: "demo",
            sceneTime: index,
          }),
        ),
      );
      const page = await listEvents(project.id, cursor);
      expect(page).toHaveLength(4);
      for (const event of page) {
        expect(seen.has(event.id)).toBe(false);
        seen.add(event.id);
      }
      cursor = String(page.at(-1)!.seq);
      expect(await listEvents(project.id, cursor)).toEqual([]);
    }
  });
});
