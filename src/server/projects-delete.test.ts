import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { closeDb, getDb, schema } from "@/server/db";
import { createProject, deleteProject, newProjectOptions } from "@/server/projects";
import { getVideoStorage } from "@/server/video-storage";
import type { Actor } from "@/server/http";

const actor = (id: string, extra: Partial<Actor> = {}): Actor => ({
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

describe("deleting a project", () => {
  const owner = actor("del-owner");
  const editor = actor("del-editor");
  const repo = { repoOwner: "github", repoName: "promo-film", repoBranch: "main" };

  beforeAll(async () => {
    process.env.GITHUB_MOCK = "1";
    const db = await getDb();
    await db.insert(schema.users).values([
      { id: owner.id, githubId: "gh-del-owner", login: owner.login, name: owner.name },
      { id: editor.id, githubId: "gh-del-editor", login: editor.login, name: editor.name },
    ]);
  });

  afterAll(async () => closeDb());

  it("lets only the owner delete, and takes notes and MP4s with it", async () => {
    const project = await createProject(owner, { title: "Launch", kind: "live", ...repo, repoPath: "videos/launch" });
    const db = await getDb();
    await db.insert(schema.projectMembers).values({ projectId: project.id, userId: editor.id, role: "editor" });
    await db.insert(schema.notes).values({
      id: "note-del-1",
      projectId: project.id,
      revisionId: project.activeRevisionId!,
      authorId: editor.id,
      body: "Cut this",
      cutTime: 1,
      frame: 30,
      scene: "intro",
      sceneTime: 1,
    } as typeof schema.notes.$inferInsert);
    await db.insert(schema.videoCuts).values({
      id: "cut-del-1",
      projectId: project.id,
      uploadedBy: owner.id,
      name: "v1.mp4",
      size: 10,
      storageKey: "cuts/cut-del-1",
    });

    await expect(deleteProject(editor, project.id)).rejects.toMatchObject({ status: 403 });
    await expect(
      deleteProject(actor(owner.id, { tokenId: "t", scope: "full" }), project.id),
    ).rejects.toMatchObject({ status: 403 });

    const discard = vi.spyOn(getVideoStorage(), "discard").mockResolvedValue();
    await expect(deleteProject(owner, project.id)).resolves.toEqual({ deleted: project.id, removedFolder: null });
    expect(discard).toHaveBeenCalledWith("cuts/cut-del-1");
    discard.mockRestore();

    expect(await db.select().from(schema.projects).where(eq(schema.projects.id, project.id))).toEqual([]);
    expect(await db.select().from(schema.notes).where(eq(schema.notes.projectId, project.id))).toEqual([]);
    await expect(deleteProject(owner, project.id)).rejects.toMatchObject({ status: 404 });
  });

  it("won't remove the top folder or an upload's folder", async () => {
    const top = await createProject(owner, { title: "Top", kind: "live", ...repo, repoPath: "" });
    await expect(deleteProject(owner, top.id, { removeFolder: true })).rejects.toMatchObject({ status: 400 });
    const upload = await createProject(owner, { title: "Upload", kind: "upload" });
    await expect(deleteProject(owner, upload.id, { removeFolder: true })).rejects.toMatchObject({ status: 400 });
    const db = await getDb();
    expect(await db.select().from(schema.projects).where(eq(schema.projects.id, top.id))).toHaveLength(1);
  });

  it("suggests film folders that have no project, so a deleted one can come back", async () => {
    const titles = (await newProjectOptions(owner)).suggestions.map((s) => `${s.repoPath}:${s.title}`);
    expect(titles).toContain("videos/launch:Launch");
    expect(titles.some((t) => t.startsWith(":"))).toBe(false);
    const again = await createProject(owner, { title: "Launch", kind: "live", ...repo, repoPath: "videos/launch" });
    expect(again.id).toBeTruthy();
    expect((await newProjectOptions(owner)).suggestions.map((s) => s.repoPath)).not.toContain("videos/launch");
  });

  it("keeps a folder that another person's project still uses", async () => {
    const shared = { ...repo, repoBranch: "shared", repoPath: "videos/launch" };
    const mine = await createProject(owner, { title: "Mine", kind: "live", ...shared });
    await createProject(editor, { title: "Theirs", kind: "live", ...shared, repoOwner: "GitHub" });
    await expect(deleteProject(owner, mine.id, { removeFolder: true })).rejects.toMatchObject({ status: 409 });
    const db = await getDb();
    expect(await db.select().from(schema.projects).where(eq(schema.projects.id, mine.id))).toHaveLength(1);
  });
});
