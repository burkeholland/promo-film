import { once } from "node:events";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, getDb, schema } from "@/server/db";
import { normalizePreviewPath } from "@/server/github";
import { createProject, setLinkAccess } from "@/server/projects";
import { createPreviewCapability } from "@/server/preview-token";
import { createPreviewServer, decodePreviewPath } from "../../server/preview-server";
import type { Actor } from "@/server/http";

describe("isolated preview security", () => {
  const actor: Actor = {
    id: "preview-owner",
    login: "preview-owner",
    name: "Preview owner",
    image: null,
    agent: null,
    tokenId: null,
    scope: null,
    projectIds: null,
    siteRole: "creator",
  };
  let baseUrl = "";
  let capability = "";
  let projectId = "";
  const server = createPreviewServer();

  beforeAll(async () => {
    process.env.GITHUB_MOCK = "1";
    const db = await getDb();
    await db.insert(schema.users).values({
      id: actor.id,
      githubId: "github-preview-owner",
      login: actor.login,
      name: actor.name,
    });
    const project = await createProject(actor, {
      title: "Preview fixture",
      kind: "live",
      repoOwner: "github",
      repoName: "promo-film",
      repoBranch: "main",
    });
    projectId = project.id;
    ({ capability } = createPreviewCapability({
      projectId: project.id,
      revisionId: project.activeRevisionId!,
      userId: actor.id,
    }));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Preview did not listen");
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closeDb();
  });

  it("rejects traversal and paths outside the film/media allowlist", () => {
    expect(() => normalizePreviewPath("../.env")).toThrow();
    expect(() => normalizePreviewPath("src/server/db/index.ts")).toThrow();
    expect(() => normalizePreviewPath("film/scenes/../../secret")).toThrow();
    expect(normalizePreviewPath("film/scenes/demo.mjs")).toBe("film/scenes/demo.mjs");
    // Newer films import shared modules such as ../lib/caption-ids.mjs.
    expect(normalizePreviewPath("lib/caption-ids.mjs")).toBe("lib/caption-ids.mjs");
    expect(() => normalizePreviewPath("lib/preview.html")).toThrow();
    expect(() => normalizePreviewPath("lib/nested/x.mjs")).toThrow();
  });

  it("serves the shell and ignores any cookies or authorization a browser attaches", async () => {
    const url = `${baseUrl}/v/${encodeURIComponent(capability)}/?channel=preview-test-channel`;
    const withCookie = await fetch(url, {
      headers: { Cookie: "authjs.session-token=secret", Authorization: "Bearer pfs_secret" },
    });
    expect(withCookie.status).toBe(200);
    expect(withCookie.headers.get("set-cookie")).toBeNull();
    expect(await withCookie.text()).not.toContain("secret");
    const forged = await fetch(`${baseUrl}/v/${encodeURIComponent(`${capability}x`)}/`, {
      headers: { Cookie: "authjs.session-token=secret" },
    });
    expect(forged.status).toBe(403);
    const shell = await fetch(url);
    expect(shell.status).toBe(200);
    expect(shell.headers.get("content-security-policy")).toContain("frame-ancestors");
    expect(shell.headers.get("set-cookie")).toBeNull();
    expect(await shell.text()).toContain("promo-film-preview");
  });

  it("cannot serve non-allowlisted repository files", async () => {
    const response = await fetch(
      `${baseUrl}/v/${encodeURIComponent(capability)}/package.json`,
    );
    expect(response.status).toBe(404);
  });

  it("caches commit files as immutable and serves byte ranges", async () => {
    const url = `${baseUrl}/v/${encodeURIComponent(capability)}/film/edit.mjs`;
    const whole = await fetch(url);
    expect(whole.status).toBe(200);
    expect(whole.headers.get("cache-control")).toContain("immutable");
    const bytes = new Uint8Array(await whole.arrayBuffer());
    const part = await fetch(url, { headers: { Range: "bytes=2-9" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe(`bytes 2-9/${bytes.byteLength}`);
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(bytes.subarray(2, 10));
    const bad = await fetch(url, { headers: { Range: `bytes=${bytes.byteLength + 5}-` } });
    expect(bad.status).toBe(416);
    const revalidated = await fetch(url, { headers: { "If-None-Match": whole.headers.get("etag")! } });
    expect(revalidated.status).toBe(304);
  });

  it("serves media only from Git, ignoring old uploaded asset rows", async () => {
    const db = await getDb();
    await db.insert(schema.projectAssets).values({
      id: "asset_leftover",
      projectId,
      path: "assets/video/ignored-take.mp4",
      mime: "video/mp4",
      size: 4,
      sha256: "0".repeat(64),
      storageKey: "assets/leftover",
      uploadedBy: actor.id,
    });
    const response = await fetch(`${baseUrl}/v/${encodeURIComponent(capability)}/media/ignored-take.mp4`);
    expect(response.status).toBe(404);
  });

  it("lets a non-member watch only while link access is on", async () => {
    const db = await getDb();
    const [project] = await db.select().from(schema.projects).where(eq(schema.projects.id, projectId));
    const { capability: stranger } = createPreviewCapability({
      projectId,
      revisionId: project.activeRevisionId!,
      userId: "preview-stranger",
    });
    const url = `${baseUrl}/v/${encodeURIComponent(stranger)}/film/edit.mjs`;
    expect((await fetch(url)).status).toBe(403);
    await setLinkAccess(projectId, true);
    try {
      expect((await fetch(url)).status).toBe(200);
    } finally {
      await setLinkAccess(projectId, false);
    }
    expect((await fetch(url)).status).toBe(403);
  });

});

describe("preview path decoding", () => {
  it("decodes ordinary escapes per segment", () => {
    expect(decodePreviewPath("film/my%20scene.mjs")).toBe("film/my scene.mjs");
  });

  it("rejects encoded separators, NUL and malformed escapes", () => {
    for (const raw of ["film%2F..%2Fsecret", "film/a%5Cb", "film/a%00b", "film/%E0%A4%A"]) {
      expect(decodePreviewPath(raw)).toBeNull();
    }
  });
});
