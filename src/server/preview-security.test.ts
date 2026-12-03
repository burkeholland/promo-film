import { once } from "node:events";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, getDb, schema } from "@/server/db";
import { normalizePreviewPath } from "@/server/github";
import { createProject } from "@/server/projects";
import { createPreviewCapability } from "@/server/preview-token";
import { uploadProjectAsset } from "@/server/assets";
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

  it("serves an uploaded recording the commit does not contain, by range and byte-exact", async () => {
    const recording = new Uint8Array(3 * 1024 * 1024 + 17);
    for (let i = 0; i < recording.length; i += 1) recording[i] = (i * 131 + 7) & 0xff;
    await uploadProjectAsset(
      projectId,
      actor,
      "assets/video/ignored-take.mp4",
      new Blob([recording]).stream(),
    );
    const url = `${baseUrl}/v/${encodeURIComponent(capability)}/media/ignored-take.mp4`;
    const head = await fetch(url, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(recording.length));
    expect(head.headers.get("content-type")).toBe("video/mp4");
    expect(head.headers.get("cache-control")).toContain("no-store");
    const start = 1024 * 1024 - 3;
    const end = 2 * 1024 * 1024 + 4;
    const part = await fetch(url, { headers: { Range: `bytes=${start}-${end}` } });
    expect(part.status).toBe(206);
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(recording.subarray(start, end + 1));
    const tail = await fetch(url, { headers: { Range: "bytes=-5" } });
    expect(new Uint8Array(await tail.arrayBuffer())).toEqual(recording.subarray(-5));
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
