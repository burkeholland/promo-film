import { readFile } from "node:fs/promises";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDb, getDb, schema } from "@/server/db";
import { renderRunner } from "@/server/env";
import type { Actor } from "@/server/http";
import { createProject } from "@/server/projects";
import {
  authorizeRender,
  beginRenderUpload,
  claimRender,
  failRender,
  failStaleRenders,
  finishRender,
  latestRender,
  reportRenderProgress,
  RENDER_HEARTBEAT_MS,
  RENDER_MAX_MS,
  renderLatest,
  startRender,
} from "@/server/renders";
import { putVideoChunk } from "@/server/videos";
import { easeTowards, filmTracker, safePath, STEPS } from "../../worker/render.mjs";

const launches = vi.hoisted(() => ({ tokens: [] as string[], fail: false }));
vi.mock("@/server/render-runner", () => ({
  launchRender: async ({ token }: { token: string }) => {
    if (launches.fail) throw new Error("no machine");
    launches.tokens.push(token);
  },
}));

const owner: Actor = {
  id: "render-owner",
  login: "render-owner",
  name: "Render owner",
  image: null,
  agent: null,
  tokenId: null,
  scope: null,
  projectIds: null,
  siteRole: "creator",
};

const request = (token: string) =>
  new Request("http://localhost/api/render-jobs/x", { headers: { Authorization: `Bearer ${token}` } });

async function loadProject(projectId: string) {
  const db = await getDb();
  const [project] = await db.select().from(schema.projects).where(eq(schema.projects.id, projectId));
  return project;
}

describe("server renders", () => {
  let projectId = "";

  beforeAll(async () => {
    process.env.GITHUB_MOCK = "1";
    const db = await getDb();
    await db.insert(schema.users).values({ id: owner.id, githubId: "gh-render-owner", login: owner.login });
    projectId = (
      await createProject(owner, {
        title: "Render test",
        kind: "live",
        repoOwner: "github",
        repoName: "promo-film",
        repoBranch: "main",
      })
    ).id;
  });

  beforeEach(() => {
    launches.tokens.length = 0;
    launches.fail = false;
  });

  afterAll(async () => closeDb());

  it("runs one render at a time from start to a captioned cut", async () => {
    const project = await loadProject(projectId);
    const started = await startRender(project, owner);
    expect(started.state).toBe("queued");
    const [token] = launches.tokens;
    expect(token).toMatch(/^pfr_/);
    await expect(startRender(project, owner)).rejects.toMatchObject({ status: 409 });

    await expect(authorizeRender(started.id, request("pfr_wrong"))).rejects.toMatchObject({ status: 401 });
    const render = await authorizeRender(started.id, request(token));
    const claim = await claimRender(render);
    const files = claim.files.map((file) => file.path);
    expect(files).toContain("film/edit.mjs");
    expect(files).toContain("render.mjs");
    await expect(claimRender(render)).rejects.toMatchObject({ status: 409 });

    const running = await authorizeRender(started.id, request(token));
    expect(await reportRenderProgress(running, { stage: "Drawing scenes", progress: 0.5 })).toEqual({
      state: "running",
    });
    const bytes = await readFile(path.join(process.cwd(), "testdata", "milestone.mp4"));
    const upload = await beginRenderUpload(running, { name: "render-test.mp4", size: bytes.byteLength });
    await putVideoChunk(projectId, upload.uploadId, 0, bytes);
    const uploaded = await authorizeRender(started.id, request(token));
    const { cut } = await finishRender(uploaded, { captions: "1\n00:00:00,000 --> 00:00:01,000\nHi\n" });
    expect(cut).toMatchObject({ projectId, hasCaptions: true });

    expect(await latestRender(projectId)).toMatchObject({ state: "done", progress: 1, cutId: cut.id });
    await expect(authorizeRender(started.id, request(token))).rejects.toMatchObject({ status: 401 });
    const db = await getDb();
    const [stored] = await db.select().from(schema.videoCuts).where(eq(schema.videoCuts.id, cut.id));
    expect(stored.captions).toContain("Hi");
  });

  it("frees the lock when the machine can't start, fails, or goes quiet", async () => {
    const project = await loadProject(projectId);
    launches.fail = true;
    await expect(startRender(project, owner)).rejects.toMatchObject({ status: 503 });
    expect(await latestRender(projectId)).toMatchObject({ state: "failed" });

    launches.fail = false;
    const failing = await startRender(project, owner);
    await failRender(await authorizeRender(failing.id, request(launches.tokens[0])), { error: "ffmpeg broke" });
    expect(await latestRender(projectId)).toMatchObject({ state: "failed", error: "ffmpeg broke" });

    const quiet = await startRender(project, owner);
    const quietToken = launches.tokens[1];
    await claimRender(await authorizeRender(quiet.id, request(quietToken)));
    const bytes = await readFile(path.join(process.cwd(), "testdata", "milestone.mp4"));
    const upload = await beginRenderUpload(await authorizeRender(quiet.id, request(quietToken)), {
      name: "late.mp4",
      size: bytes.byteLength,
    });
    await putVideoChunk(projectId, upload.uploadId, 0, bytes);
    const late = await authorizeRender(quiet.id, request(quietToken));
    expect(await failStaleRenders(projectId, new Date(Date.now() + RENDER_HEARTBEAT_MS + 1000))).toBe(1);
    // A finish that was already in flight can't turn the failed render back into done.
    await expect(finishRender(late, {})).rejects.toMatchObject({ status: 409 });
    expect(await latestRender(projectId)).toMatchObject({
      state: "failed",
      error: "The render stopped responding",
    });
    await expect(startRender(project, owner)).resolves.toMatchObject({ state: "queued" });
  });

  it("stops a render that runs far too long even while it checks in", async () => {
    const project = await loadProject(projectId);
    await failStaleRenders(projectId, new Date(Date.now() + RENDER_MAX_MS + 1000));
    const long = await startRender(project, owner);
    const token = launches.tokens[0];
    const running = await authorizeRender(long.id, request(token));
    await claimRender(running);
    const later = new Date(Date.now() + RENDER_MAX_MS + 1000);
    const db = await getDb();
    await db.update(schema.renders).set({ heartbeatAt: later }).where(eq(schema.renders.id, long.id));
    expect(await failStaleRenders(projectId, later)).toBe(1);
    expect(await latestRender(projectId)).toMatchObject({
      state: "failed",
      error: "The render took too long and was stopped",
    });
  });
  it("renders each new version on its own, after the render already going", async () => {
    await failStaleRenders(projectId, new Date(Date.now() + RENDER_MAX_MS + 1000));
    process.env.PROMO_AUTO_RENDER = "1";
    try {
      const other = { ...owner, id: "render-owner-2", login: "render-owner-2" };
      await (await getDb())
        .insert(schema.users)
        .values({ id: other.id, githubId: "gh-render-owner-2", login: other.login });
      const created = await createProject(other, {
        title: "Auto render",
        kind: "live",
        repoOwner: "github",
        repoName: "promo-film",
        repoBranch: "main",
      });
      const first = await latestRender(created.id);
      expect(first).toMatchObject({ state: "queued", revisionId: created.activeRevisionId });
      // A version is tried once; a failed render waits for someone to press Render MP4.
      expect(await renderLatest(created.id)).toBeNull();

      const db = await getDb();
      const [next] = await db
        .insert(schema.revisions)
        .values({ id: "rev_auto_next", projectId: created.id, sha: "b".repeat(40), branch: "main" })
        .returning();
      await db.update(schema.projects).set({ activeRevisionId: next.id }).where(eq(schema.projects.id, created.id));
      // One render at a time: the new version waits for the one going.
      expect(await renderLatest(created.id)).toBeNull();
      expect(await latestRender(created.id)).toMatchObject({ id: first!.id });

      // A render machine that stops checking in also lets the next version start.
      await failStaleRenders(created.id, new Date(Date.now() + RENDER_MAX_MS + 1000));
      await vi.waitFor(async () =>
        expect(await latestRender(created.id)).toMatchObject({ state: "queued", revisionId: next.id }),
      );
    } finally {
      delete process.env.PROMO_AUTO_RENDER;
    }
  });
});

describe("render worker helpers", () => {
  it("never runs renders on the app machine in production", () => {
    type AppEnv = Parameters<typeof renderRunner>[0];
    const production = { NODE_ENV: "production" } as const;
    expect(renderRunner({ ...production, PROMO_RENDER_RUNNER: "local" } as AppEnv)).toBe("off");
    expect(renderRunner({ ...production, PROMO_RENDER_RUNNER: "aca", PROMO_RENDER_JOB_ID: "/jobs/x" } as AppEnv)).toBe("aca");
  });
  it("averages scene progress from the kit's output and names the scene going", () => {
    const tracker = filmTracker(["intro", "demo"]);
    expect(tracker.stage).toBe("Rendering scene 1 of 2");
    expect(tracker.line("intro: frame 30/60  30.0 fps")).toBe(true);
    expect(tracker.value).toBe(0.25);
    expect(tracker.line("intro: wrote build/intro.mp4 in 9s")).toBe(true);
    expect(tracker.line("demo: 3 browsers ready in 4.4s")).toBe(true);
    expect(tracker.stage).toBe("Rendering scene 2 of 2");
    expect(tracker.value).toBe(0.5);
    expect(tracker.line("other: frame 1/2")).toBe(false);
    expect(tracker.line("demo: up to date")).toBe(true);
    expect(tracker.value).toBe(1);
    expect(tracker.stage).toBe("Rendering scene 2 of 2");
  });

  it("eases a quiet step along without reaching the next one", () => {
    expect(easeTowards(0.88, 0.95, 0, 90_000)).toBe(0.88);
    const later = easeTowards(0.88, 0.95, 90_000, 90_000);
    expect(later).toBeGreaterThan(0.9);
    expect(easeTowards(0.88, 0.95, 60 * 60_000, 90_000)).toBeLessThan(0.95);
    expect(STEPS.films).toBeLessThan(STEPS.composing);
  });

  it("keeps downloaded files inside the project", () => {
    const root = path.resolve("render-root");
    expect(safePath(root, "film/edit.mjs")).toBe(path.join(root, "film", "edit.mjs"));
    expect(() => safePath(root, "../secret")).toThrow();
    expect(() => safePath(root, path.resolve("elsewhere"))).toThrow();
  });
});
