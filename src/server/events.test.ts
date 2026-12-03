import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, getDb, schema } from "@/server/db";
import { listEvents, parseEventCursor } from "@/server/events";
import { receivePush } from "@/server/github-webhook";
import type { Actor } from "@/server/http";
import { createProject, visibleProjects } from "@/server/projects";
import { createNote } from "@/server/review";
import { contentDisposition } from "@/app/api/cuts/[id]/route";
import { pollLiveRevisions } from "../../server/revision-poll";

afterAll(async () => closeDb());

const person = (id: string, extra: Partial<Actor> = {}): Actor => ({
  id,
  login: id,
  name: id,
  image: null,
  agent: null,
  tokenId: null,
  scope: null,
  projectIds: null,
  siteRole: "creator",
  ...extra,
});

describe("events, project scope and uniqueness", () => {
  const owner = person("events-owner");
  let first = "";
  let second = "";
  let revisionId = "";

  beforeAll(async () => {
    process.env.GITHUB_MOCK = "1";
    const db = await getDb();
    await db.insert(schema.users).values({ id: owner.id, githubId: "gh-events-owner", login: owner.login });
    const a = await createProject(owner, {
      title: "First",
      kind: "live",
      repoOwner: "GitHub",
      repoName: "Promo-Film",
      repoBranch: "main",
    });
    first = a.id;
    revisionId = a.activeRevisionId!;
    second = (
      await createProject(owner, {
        title: "Second folder",
        kind: "live",
        repoOwner: "github",
        repoName: "promo-film",
        repoBranch: "main",
        repoPath: "videos/launch",
      })
    ).id;
  });


  it("hands back a cursor that never repeats or skips an event", async () => {
    const page = await listEvents(first, null);
    expect(page.length).toBeGreaterThan(0);
    let cursor = String(page.at(-1)!.seq);
    expect(await listEvents(first, cursor)).toEqual([]);
    const seen = new Set(page.map((event) => event.id));
    // Many events committed in the same millisecond still get distinct, ordered sequence numbers.
    await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        createNote(first, owner, {
          revisionId,
          body: `Burst ${index}`,
          cutTime: index,
          frame: index * 30,
          scene: "demo",
          sceneTime: index,
        }),
      ),
    );
    const next = await listEvents(first, cursor);
    expect(next).toHaveLength(12);
    for (const event of next) {
      expect(seen.has(event.id)).toBe(false);
      seen.add(event.id);
    }
    const seqs = next.map((event) => event.seq);
    expect([...seqs].sort((x, y) => x - y)).toEqual(seqs);
    cursor = String(next.at(-1)!.seq);
    expect(await listEvents(first, cursor)).toEqual([]);
    // Events of another project never leak into this cursor.
    expect((await listEvents(first, "0")).every((event) => event.projectId === first)).toBe(true);
  });

  it("treats an old timestamp cursor as the start rather than failing", () => {
    expect(parseEventCursor("2026-01-01T00:00:00.000Z")).toBe(0);
    expect(parseEventCursor("42")).toBe(42);
    expect(parseEventCursor(null)).toBe(0);
  });

  it("allows one project per repository, branch and folder, ignoring name case", async () => {
    await expect(
      createProject(owner, {
        title: "Duplicate",
        kind: "live",
        repoOwner: "GITHUB",
        repoName: "promo-film",
        repoBranch: "main",
      }),
    ).rejects.toMatchObject({ status: 409 });
    const otherBranch = await createProject(owner, {
      title: "Other branch",
      kind: "live",
      repoOwner: "github",
      repoName: "promo-film",
      repoBranch: "v2",
    });
    expect(otherBranch.repoOwner).toBe("github");
    expect(otherBranch.repoName).toBe("promo-film");
  });

  it("refuses a live project whose folder has no film/edit.mjs", async () => {
    await expect(
      createProject(owner, {
        title: "Wrong folder",
        kind: "live",
        repoOwner: "github",
        repoName: "promo-film",
        repoBranch: "main",
        repoPath: "videos/missing",
      }),
    ).rejects.toMatchObject({ status: 400, message: expect.stringContaining("No film/edit.mjs") });
  });

  it("limits a project-scoped key to its projects and stops it creating new ones", async () => {
    const scoped = person(owner.id, { agent: "Fixer", tokenId: "tok", scope: "full", projectIds: [second] });
    expect((await visibleProjects(scoped)).map((project) => project.id)).toEqual([second]);
    expect((await visibleProjects(owner)).length).toBeGreaterThanOrEqual(3);
    await expect(
      createProject(scoped, { title: "Sneaky", kind: "upload" }),
    ).rejects.toMatchObject({ status: 403 });
    const reviewKey = person(owner.id, { agent: "Fixer", tokenId: "tok2", scope: "comment" });
    await expect(createProject(reviewKey, { title: "Nope", kind: "upload" })).rejects.toMatchObject({
      status: 403,
    });
  });

  it("matches webhook pushes whatever case GitHub sends, and records only new commits", async () => {
    const before = (await listEvents(first, "0")).length;
    const refreshed = await receivePush({
      ref: "refs/heads/main",
      repository: { name: "PROMO-FILM", owner: { login: "GitHub" } },
    });
    expect(refreshed.map((item) => item.project?.id).sort()).toEqual([first, second].sort());
    expect(refreshed.every((item) => item.changed === false)).toBe(true);
    expect((await listEvents(first, "0")).length).toBe(before);
    process.env.GITHUB_MOCK_SHA = "3".repeat(40);
    try {
      const moved = await receivePush({
        ref: "refs/heads/main",
        repository: { name: "promo-film", owner: { login: "github" } },
      });
      expect(moved.every((item) => item.changed)).toBe(true);
      const events = await listEvents(first, "0");
      expect(events.at(-1)).toMatchObject({ type: "revision.created" });
    } finally {
      delete process.env.GITHUB_MOCK_SHA;
    }
  });
});

describe("revision poll", () => {
  it("refreshes only projects someone has open, and only when the branch moved", async () => {
    const db = await getDb();
    const [open] = await db.select().from(schema.projects).where(eq(schema.projects.repoBranch, "v2"));
    await db.insert(schema.presence).values({
      projectId: open.id,
      userId: open.ownerId,
      sessionId: "poll-session",
      seenAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
    });
    expect(await pollLiveRevisions()).toBe(0);
    process.env.GITHUB_MOCK_SHA = "4".repeat(40);
    try {
      expect(await pollLiveRevisions()).toBe(1);
      const [after] = await db.select().from(schema.projects).where(eq(schema.projects.id, open.id));
      expect(after.activeRevisionId).not.toBe(open.activeRevisionId);
    } finally {
      delete process.env.GITHUB_MOCK_SHA;
    }
  });
});

describe("milestone download names", () => {
  it("keeps a Unicode name exact with an ASCII fallback", () => {
    const header = contentDisposition('Café "final" 🎬.mp4');
    expect(header).toContain(`filename="Cafe final .mp4"`);
    expect(header).toContain("filename*=UTF-8''Caf%C3%A9%20%22final%22%20%F0%9F%8E%AC.mp4");
    expect(contentDisposition("🎬.mp4")).toContain('filename="video.mp4"');
    expect(contentDisposition("🎬")).toContain('filename="video.mp4"');
  });
});
