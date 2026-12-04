import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, getDb, schema } from "@/server/db";
import { createPreviewCapability } from "@/server/preview-token";
import { clearRepoFileCache } from "@/server/repo-files";
import { createPreviewServer } from "../../server/preview-server";

// A stand-in for api.github.com and github.com's Git LFS endpoint, so the real (non-mock) code
// path runs: raw contents, LFS pointer, batch API, signed download link and byte ranges.
const SHA = "a".repeat(40);
const TOKEN = "test-token";
const png = new Uint8Array(4096);
for (let i = 0; i < png.length; i += 1) png[i] = (i * 37 + 0x80) & 0xff;
png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const recording = Buffer.alloc(30 * 1024 * 1024 + 123);
for (let i = 0; i + 4 <= recording.length; i += 4) recording.writeUInt32LE((i * 2654435761) >>> 0, i);
const oid = createHash("sha256").update(recording).digest("hex");
const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize ${recording.length}\n`;
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
// A recording committed to Git as a normal file, big enough to be kept on disk.
const plain = recording.subarray(0, 12 * 1024 * 1024 + 7);

describe("preview sources from GitHub (no mock)", () => {
  const hits = { raw: 0, batch: 0, download: 0, ranges: [] as string[] };
  let github: Server;
  let base = "";
  let preview: Server;
  let previewBase = "";
  let capability = "";

  beforeAll(async () => {
    github = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://github.test");
      if (url.pathname.startsWith("/repos/acme/film/contents/")) {
        hits.raw += 1;
        if (request.headers.authorization !== `Bearer ${TOKEN}` || url.searchParams.get("ref") !== SHA) {
          response.writeHead(401).end();
          return;
        }
        const file = decodeURIComponent(url.pathname.slice("/repos/acme/film/contents/".length));
        if (file === "film/assets/logo.png") {
          response.writeHead(200, { "content-type": "application/octet-stream" }).end(Buffer.from(png));
        } else if (file === "assets/video/take.mp4") {
          response.writeHead(200, { "content-type": "application/octet-stream" }).end(pointer);
        } else if (file === "assets/video/plain.mp4") {
          response.writeHead(200, { "content-type": "application/octet-stream", "content-length": plain.length }).end(plain);
        } else {
          response.writeHead(404).end();
        }
        return;
      }
      if (url.pathname === "/acme/film.git/info/lfs/objects/batch" && request.method === "POST") {
        hits.batch += 1;
        const basic = `Basic ${Buffer.from(`x-access-token:${TOKEN}`).toString("base64")}`;
        if (request.headers.authorization !== basic) {
          response.writeHead(401).end();
          return;
        }
        response.writeHead(200, { "content-type": "application/vnd.git-lfs+json" });
        response.end(
          JSON.stringify({
            objects: [
              {
                oid,
                size: recording.length,
                actions: {
                  download: { href: `${base}/lfs/${oid}`, header: { "x-signed": "yes" }, expires_in: 3600 },
                },
              },
            ],
          }),
        );
        return;
      }
      if (url.pathname === `/lfs/${oid}`) {
        hits.download += 1;
        if (request.headers["x-signed"] !== "yes") {
          response.writeHead(403).end();
          return;
        }
        const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? "");
        if (!range) {
          response.writeHead(200, { "content-length": recording.length }).end(recording);
          return;
        }
        hits.ranges.push(request.headers.range!);
        const start = Number(range[1]);
        const end = Number(range[2]);
        response.writeHead(206, {
          "content-length": end - start + 1,
          "content-range": `bytes ${start}-${end}/${recording.length}`,
        });
        response.end(recording.subarray(start, end + 1));
        return;
      }
      response.writeHead(404).end();
    });
    github.listen(0, "127.0.0.1");
    await once(github, "listening");
    const address = github.address();
    if (!address || typeof address === "string") throw new Error("fake GitHub did not listen");
    base = `http://127.0.0.1:${address.port}`;
    delete process.env.GITHUB_MOCK;
    process.env.GITHUB_TOKEN = TOKEN;
    process.env.GITHUB_API_URL = base;
    process.env.GITHUB_WEB_URL = base;
    clearRepoFileCache();

    const db = await getDb();
    await db.insert(schema.users).values({ id: "lfs-owner", githubId: "gh-lfs-owner", login: "lfs-owner" });
    await db.insert(schema.projects).values({
      id: "proj_lfs",
      ownerId: "lfs-owner",
      title: "LFS fixture",
      kind: "live",
      repoOwner: "acme",
      repoName: "film",
      repoBranch: "main",
      repoPath: "",
    });
    await db.insert(schema.projectMembers).values({ projectId: "proj_lfs", userId: "lfs-owner", role: "owner" });
    await db.insert(schema.revisions).values({ id: "rev_lfs", projectId: "proj_lfs", sha: SHA, branch: "main" });
    ({ capability } = createPreviewCapability({ projectId: "proj_lfs", revisionId: "rev_lfs", userId: "lfs-owner" }));

    preview = createPreviewServer();
    preview.listen(0, "127.0.0.1");
    await once(preview, "listening");
    const previewAddress = preview.address();
    if (!previewAddress || typeof previewAddress === "string") throw new Error("preview did not listen");
    previewBase = `http://127.0.0.1:${previewAddress.port}/v/${encodeURIComponent(capability)}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => preview.close(() => resolve()));
    await new Promise<void>((resolve) => github.close(() => resolve()));
    delete process.env.GITHUB_TOKEN;
    delete process.env.GITHUB_API_URL;
    delete process.env.GITHUB_WEB_URL;
    await closeDb();
  });

  it("serves a binary file byte-for-byte and caches it by commit", async () => {
    const response = await fetch(`${previewBase}/film/assets/logo.png`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toContain("immutable");
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect(bytes.byteLength).toBe(png.byteLength);
    expect(sha256(bytes)).toBe(sha256(png));
    const rawHits = hits.raw;
    const again = await fetch(`${previewBase}/film/assets/logo.png`, { headers: { Range: "bytes=0-7" } });
    expect(again.status).toBe(206);
    expect([...new Uint8Array(await again.arrayBuffer())]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(hits.raw).toBe(rawHits);
  });

  it("streams a Git LFS recording over 25 MB by byte range", async () => {
    const head = await fetch(`${previewBase}/media/take.mp4`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(recording.length));
    expect(head.headers.get("content-type")).toBe("video/mp4");
    expect(head.headers.get("accept-ranges")).toBe("bytes");

    const start = 26 * 1024 * 1024 + 5;
    const end = start + 65_535;
    const part = await fetch(`${previewBase}/media/take.mp4`, { headers: { Range: `bytes=${start}-${end}` } });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe(`bytes ${start}-${end}/${recording.length}`);
    expect(sha256(new Uint8Array(await part.arrayBuffer()))).toBe(sha256(recording.subarray(start, end + 1)));
    expect(hits.ranges).toContain(`bytes=${start}-${end}`);

    const tail = await fetch(`${previewBase}/media/take.mp4`, { headers: { Range: "bytes=-10" } });
    expect(tail.status).toBe(206);
    expect(Buffer.from(await tail.arrayBuffer())).toEqual(recording.subarray(-10));

    const whole = await fetch(`${previewBase}/media/take.mp4`);
    expect(whole.status).toBe(200);
    expect(sha256(new Uint8Array(await whole.arrayBuffer()))).toBe(oid);
    // The signed link is reused until it nears expiry instead of asking the batch API every time.
    expect(hits.batch).toBe(1);
  });

  it("downloads a large Git recording once, then serves byte ranges from disk", async () => {
    const before = hits.raw;
    const head = await fetch(`${previewBase}/media/plain.mp4`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(plain.length));
    for (const start of [0, 9 * 1024 * 1024 + 3, plain.length - 4096]) {
      const end = Math.min(start + 65_535, plain.length - 1);
      const part = await fetch(`${previewBase}/media/plain.mp4`, { headers: { Range: `bytes=${start}-${end}` } });
      expect(part.status).toBe(206);
      expect(sha256(new Uint8Array(await part.arrayBuffer()))).toBe(sha256(plain.subarray(start, end + 1)));
    }
    const whole = await fetch(`${previewBase}/media/plain.mp4`);
    expect(sha256(new Uint8Array(await whole.arrayBuffer()))).toBe(sha256(plain));
    expect(hits.raw - before).toBe(1);
  });

  it("answers 404 for files the commit does not have", async () => {
    const response = await fetch(`${previewBase}/film/missing.mjs`);
    expect(response.status).toBe(404);
  });
});
