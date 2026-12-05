import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, getDb, schema } from "@/server/db";
import { listEvents, parseEventCursor } from "@/server/events";
import { pushedPaths, receivePush } from "@/server/github-webhook";
import type { Actor } from "@/server/http";
import { createProject, touchesFolder, visibleProjects } from "@/server/projects";
import { createNote } from "@/server/review";
import { contentDisposition } from "@/app/api/cuts/[id]/route";
import { cutDownloadBase, cutFileBase, getVideoCut } from "@/server/videos";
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

  it("adds a version only for projects whose folder the push changed", async () => {
    const db = await getDb();
    const active = async (projectId: string) =>
      (await db.select().from(schema.projects).where(eq(schema.projects.id, projectId)))[0]
        .activeRevisionId;
    const shaOf = async (projectId: string) =>
      (
        await db
          .select({ sha: schema.revisions.sha })
          .from(schema.revisions)
          .where(eq(schema.revisions.id, (await active(projectId))!))
      )[0].sha;
    let head = "";
    const push = (
      sha: string,
      commits: Array<{ added?: string[]; modified?: string[]; removed?: string[] }>,
      before = head,
    ) => {
      process.env.GITHUB_MOCK_SHA = sha;
      head = sha;
      return receivePush({
        ref: "refs/heads/main",
        before,
        after: sha,
        repository: { name: "promo-film", owner: { login: "github" } },
        commits: commits.map((commit) => ({ added: [], modified: [], removed: [], ...commit })),
      });
    };
    try {
      head = await shaOf(second);
      const secondBefore = await active(second);
      const elsewhere = await push("5".repeat(40), [{ modified: ["videos/other/film/edit.mjs"] }]);
      expect(elsewhere.find((item) => item.project.id === first)?.changed).toBe(true);
      expect(elsewhere.find((item) => item.project.id === second)?.changed).toBe(false);
      expect(await active(second)).toBe(secondBefore);

      // "videos/launch-2" shares a prefix but is a different folder.
      const lookalike = await push("6".repeat(40), [{ added: ["videos/launch-2/a.txt"] }]);
      expect(lookalike.find((item) => item.project.id === second)?.changed).toBe(false);

      const inside = await push("7".repeat(40), [
        { modified: ["README.md"] },
        { removed: ["videos/launch/film/scenes/old.html"] },
      ]);
      expect(inside.every((item) => item.changed)).toBe(true);
      expect(await active(second)).not.toBe(secondBefore);

      // A full page of commits may be missing some, so GitHub's compare list decides.
      const many = Array.from({ length: 20 }, () => ({ modified: ["notes.md"] }));
      process.env.GITHUB_MOCK_CHANGED_PATHS = "notes.md,videos/launch/assets/voice.wav";
      expect((await push("8".repeat(40), many)).every((item) => item.changed)).toBe(true);
      process.env.GITHUB_MOCK_CHANGED_PATHS = "notes.md";
      const skipped = await push("9".repeat(40), many);
      expect(skipped.find((item) => item.project.id === second)?.changed).toBe(false);

      // A lost delivery left the branch further ahead than the active version, so this push's
      // own list (outside the folder) isn't enough: the compare from the active version decides.
      process.env.GITHUB_MOCK_CHANGED_PATHS = "videos/launch/film/edit.mjs,notes.md";
      const afterLost = await push("a".repeat(40), [{ modified: ["notes.md"] }], "b".repeat(40));
      expect(afterLost.find((item) => item.project.id === second)?.changed).toBe(true);
    } finally {
      delete process.env.GITHUB_MOCK_SHA;
      delete process.env.GITHUB_MOCK_CHANGED_PATHS;
    }
  });

  it("can't trust a push's file list when it is capped, forced or starts a branch", () => {
    const base = {
      ref: "refs/heads/main",
      before: "1".repeat(40),
      commits: [{ added: ["a"], modified: ["b"], removed: ["a"] }],
    };
    expect(pushedPaths(base)).toEqual(["a", "b"]);
    expect(pushedPaths({ ...base, forced: true })).toBeNull();
    expect(pushedPaths({ ...base, created: true })).toBeNull();
    expect(pushedPaths({ ...base, before: "0".repeat(40) })).toBeNull();
    expect(pushedPaths({ ...base, commits: undefined })).toBeNull();
    expect(pushedPaths({ ...base, commits: Array(20).fill(base.commits[0]) })).toBeNull();
    expect(touchesFolder(["anything"], "")).toBe(true);
    expect(touchesFolder(["videos/launch"], "videos/launch")).toBe(true);
    expect(touchesFolder(["videos/launcher/x"], "videos/launch")).toBe(false);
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

  it("skips a branch move that leaves an open project's folder alone", async () => {
    const db = await getDb();
    const [folder] = await db
      .select()
      .from(schema.projects)
      .where(eq(schema.projects.repoPath, "videos/launch"));
    await db.insert(schema.presence).values({
      projectId: folder.id,
      userId: folder.ownerId,
      sessionId: "poll-folder",
      seenAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
    });
    const activeNow = async () =>
      (await db.select().from(schema.projects).where(eq(schema.projects.id, folder.id)))[0]
        .activeRevisionId;
    const start = await activeNow();
    // The v2 project polled above is still at "4"s, so only the folder project can move.
    process.env.GITHUB_MOCK_SHA = "4".repeat(40);
    process.env.GITHUB_MOCK_CHANGED_PATHS = "videos/other/film/edit.mjs";
    try {
      expect(await pollLiveRevisions()).toBe(0);
      expect(await activeNow()).toBe(start);
      process.env.GITHUB_MOCK_CHANGED_PATHS = "videos/launch/film/edit.mjs";
      // Remembered as unchanged for this head, so it isn't compared again.
      expect(await pollLiveRevisions()).toBe(0);
      process.env.GITHUB_MOCK_SHA = "c".repeat(40);
      expect(await pollLiveRevisions()).toBeGreaterThanOrEqual(1);
      expect(await activeNow()).not.toBe(start);
    } finally {
      delete process.env.GITHUB_MOCK_SHA;
      delete process.env.GITHUB_MOCK_CHANGED_PATHS;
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

  it("saves a download as project-title-vN", () => {
    expect(cutFileBase("Code Mode: Launch!", 3)).toBe("code-mode-launch-v3");
    expect(cutFileBase("Café déjà vu", 1)).toBe("cafe-deja-vu-v1");
    expect(cutFileBase("🎬", 2)).toBe("promo-v2");
    expect(contentDisposition("code-mode-v3.mp4", "attachment")).toMatch(/^attachment; filename="code-mode-v3\.mp4"/);
  });

  it("numbers cuts oldest first, even with microsecond timestamps", async () => {
    const owner = person("cuts-owner");
    const db = await getDb();
    await db.insert(schema.users).values({ id: owner.id, githubId: "gh-cuts-owner", login: owner.login });
    const project = await createProject(owner, { title: "Code Mode: Launch!", kind: "upload" });
    const stamps = ["2026-01-01 10:00:00.100123+00", "2026-01-01 10:00:00.200456+00", "2026-01-01 10:00:00.300789+00"];
    for (const [i, stamp] of stamps.entries()) {
      await db.execute(
        sql`insert into video_cut (id, project_id, uploaded_by, name, size, storage_key, created_at)
            values (${`cut-${i}`}, ${project.id}, ${owner.id}, 'x.mp4', 1, ${`key-${i}`}, ${stamp}::timestamptz)`,
      );
    }
    for (const i of [0, 1, 2]) {
      const cut = await getVideoCut(`cut-${i}`);
      expect(await cutDownloadBase(cut!)).toBe(`code-mode-launch-v${i + 1}`);
    }
  });
});
