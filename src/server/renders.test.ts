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
  startRender,
} from "@/server/renders";
import { putVideoChunk } from "@/server/videos";
import { filmTracker, safePath } from "../../worker/render.mjs";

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
});

describe("render worker helpers", () => {
  it("never runs renders on the app machine in production", () => {
    type AppEnv = Parameters<typeof renderRunner>[0];
    const production = { NODE_ENV: "production" } as const;
    expect(renderRunner({ ...production, PROMO_RENDER_RUNNER: "local" } as AppEnv)).toBe("off");
    expect(renderRunner({ ...production, PROMO_RENDER_RUNNER: "aca", PROMO_RENDER_JOB_ID: "/jobs/x" } as AppEnv)).toBe("aca");
  });
  it("averages scene progress from the kit's output", () => {
    const tracker = filmTracker(["intro", "demo"]);
    expect(tracker.line("intro: frame 30/60  30.0 fps")).toBe(true);
    expect(tracker.value).toBe(0.25);
    expect(tracker.line("demo: up to date")).toBe(true);
    expect(tracker.line("other: frame 1/2")).toBe(false);
    expect(tracker.value).toBe(0.75);
  });

  it("keeps downloaded files inside the project", () => {
    const root = path.resolve("render-root");
    expect(safePath(root, "film/edit.mjs")).toBe(path.join(root, "film", "edit.mjs"));
    expect(() => safePath(root, "../secret")).toThrow();
    expect(() => safePath(root, path.resolve("elsewhere"))).toThrow();
  });
});
