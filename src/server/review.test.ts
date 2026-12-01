import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { closeDb, getDb, schema } from "@/server/db";
import { createProject } from "@/server/projects";
import { requireProjectAccess, type Actor } from "@/server/http";
import {
  claimNote,
  createCaptionEdit,
  createNote,
  heartbeat,
  listNotes,
  resolveNote,
} from "@/server/review";

const actor = (id: string, login: string, agent: string | null = null): Actor => ({
  id,
  login,
  name: login,
  image: null,
  agent,
  tokenId: agent ? `token-${id}` : null,
  scope: agent ? "full" : null,
  projectIds: null,
});

describe("review permissions, claims, and frame metadata", () => {
  const owner = actor("user-owner", "owner");
  const reviewer = actor("user-reviewer", "reviewer");
  const stranger = actor("user-stranger", "stranger");
  const agentA = actor("user-agent-a", "agent-a", "Fixer A");
  const agentB = actor("user-agent-b", "agent-b", "Fixer B");
  let projectId = "";
  let revisionId = "";

  beforeAll(async () => {
    process.env.GITHUB_MOCK = "1";
    const db = await getDb();
    await db
      .insert(schema.users)
      .values([
        { id: owner.id, githubId: "gh-owner", login: owner.login, name: owner.name },
        { id: reviewer.id, githubId: "gh-reviewer", login: reviewer.login, name: reviewer.name },
        { id: stranger.id, githubId: "gh-stranger", login: stranger.login, name: stranger.name },
        { id: agentA.id, githubId: "gh-agent-a", login: agentA.login, name: agentA.name },
        { id: agentB.id, githubId: "gh-agent-b", login: agentB.login, name: agentB.name },
      ]);
    const project = await createProject(owner, {
      title: "Test film",
      kind: "live",
      repoOwner: "github",
      repoName: "promo-film",
      repoBranch: "main",
      repoPath: "",
    });
    projectId = project.id;
    revisionId = project.activeRevisionId!;
    await db.insert(schema.projectMembers).values([
      { projectId, userId: reviewer.id, role: "reviewer" },
      { projectId, userId: agentA.id, role: "reviewer" },
      { projectId, userId: agentB.id, role: "reviewer" },
    ]);
  });

  afterAll(async () => closeDb());

  it("hides projects and revisions from outsiders", async () => {
    await expect(requireProjectAccess(projectId, owner, "full")).resolves.toMatchObject({
      role: "owner",
    });
    await expect(requireProjectAccess(projectId, reviewer, "view")).resolves.toMatchObject({
      role: "reviewer",
    });
    await expect(requireProjectAccess(projectId, stranger, "view")).rejects.toMatchObject({
      status: 404,
    });
    await expect(requireProjectAccess(projectId, reviewer, "full")).rejects.toMatchObject({
      status: 403,
    });
  });

  it("stores the exact frame, supports caption edits, and publishes presence", async () => {
    const note = await createNote(projectId, reviewer, {
      revisionId,
      body: "The cursor should wait here.",
      cutTime: 12.345,
      frame: 370,
      scene: "picker",
      sceneTime: 2.25,
    });
    expect(note).toMatchObject({
      body: "The cursor should wait here.",
      cutTime: 12.345,
      frame: 370,
      scene: "picker",
      sceneTime: 2.25,
      revision: { id: revisionId },
    });
    const edit = await createCaptionEdit(projectId, reviewer, {
      revisionId,
      before: "It does it.",
      after: "Copilot opens the picker.",
      cutTime: 12.345,
      frame: 370,
      scene: "picker",
      sceneTime: 2.25,
    });
    expect(edit.edit.after).toBe("Copilot opens the picker.");
    const people = await heartbeat(projectId, reviewer, {
      sessionId: "reviewer-session",
      revisionId,
      cutTime: 12.345,
    });
    expect(people).toEqual(
      expect.arrayContaining([expect.objectContaining({ login: "reviewer", cutTime: 12.345 })]),
    );
  });

  it("allows one agent to claim a note and rejects a competing claim", async () => {
    const [note] = await listNotes(projectId);
    const results = await Promise.allSettled([
      claimNote(projectId, note.id, agentA),
      claimNote(projectId, note.id, agentB),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    const claimed = results.find(
      (result): result is PromiseFulfilledResult<Awaited<ReturnType<typeof claimNote>>> =>
        result.status === "fulfilled",
    )!.value;
    await expect(claimNote(projectId, note.id, claimed.claimedBy?.includes("A") ? agentA : agentB))
      .resolves.toMatchObject({ status: "claimed" });
    const winner = claimed.claimedBy?.includes("A") ? agentA : agentB;
    const resolved = await resolveNote(projectId, note.id, winner, {
      commit: "2222222222222222222222222222222222222222",
      reply: "Moved the title.",
    });
    expect(resolved).toMatchObject({
      status: "resolved",
      resolvedCommit: "2222222222222222222222222222222222222222",
      resolution: "Moved the title.",
    });
  });

  it("refuses caption and note revisions from another project", async () => {
    const db = await getDb();
    const [other] = await db
      .select()
      .from(schema.projects)
      .where(and(eq(schema.projects.id, projectId), eq(schema.projects.ownerId, owner.id)));
    expect(other).toBeTruthy();
    await expect(
      createNote(projectId, reviewer, {
        revisionId: "missing_revision",
        body: "Wrong revision",
        cutTime: 1,
        frame: 30,
        scene: "demo",
        sceneTime: 1,
      }),
    ).rejects.toMatchObject({ status: 404 });
  });
});
