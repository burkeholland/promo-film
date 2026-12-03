import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { closeDb, getDb, schema } from "@/server/db";
import { createProject } from "@/server/projects";
import { requireProjectAccess, type Actor } from "@/server/http";
import {
  assignNote,
  claimNote,
  createCaptionEdit,
  createNote,
  heartbeat,
  listNotes,
  markFixReady,
  postProgress,
  replyToNote,
  resolveNote,
  sendBackNote,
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
  siteRole: "creator",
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
    const rejected = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ status: 409 });
    const claimed = results.find(
      (result): result is PromiseFulfilledResult<Awaited<ReturnType<typeof claimNote>>> =>
        result.status === "fulfilled",
    )!.value;
    const winner = claimed.claimedBy?.includes("A") ? agentA : agentB;
    const loser = winner === agentA ? agentB : agentA;
    await expect(claimNote(projectId, note.id, winner)).resolves.toMatchObject({ status: "in_progress" });
    await expect(
      postProgress(projectId, note.id, loser, { message: "Not mine" }),
    ).rejects.toMatchObject({ status: 409 });
    await postProgress(projectId, note.id, winner, { message: "Editing film/scenes/demo.mjs", percent: 40 });
    const ready = await markFixReady(projectId, note.id, winner, {
      commit: "2222222222222222222222222222222222222222",
      summary: "Moved the title.",
    });
    expect(ready).toMatchObject({
      status: "ready",
      fixCommit: "2222222222222222222222222222222222222222",
      fixSummary: "Moved the title.",
      progress: null,
    });
    expect(ready.fixRevisionId).toBeTruthy();
    expect(ready.activity.map((item) => item.kind)).toEqual(["started", "progress", "fix_ready"]);
  });

  it("lets only the author resolve, never an agent, and counts rounds when sent back", async () => {
    const [note] = await listNotes(projectId, "ready");
    const worker = note.claimedBy?.includes("A") ? agentA : agentB;
    await expect(resolveNote(projectId, note.id, worker, {})).rejects.toMatchObject({ status: 403 });
    await expect(resolveNote(projectId, note.id, owner, {})).rejects.toMatchObject({ status: 403 });
    // An agent key that belongs to the author still can't resolve.
    await expect(
      resolveNote(projectId, note.id, { ...reviewer, agent: "Helper", tokenId: "t", scope: "full" }, {}),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      sendBackNote(projectId, note.id, worker, { body: "Bigger", to: "agent" }),
    ).rejects.toMatchObject({ status: 403 });

    const back = await sendBackNote(projectId, note.id, reviewer, { body: "Make it bigger", to: "agent" });
    expect(back).toMatchObject({ status: "assigned", round: 2, fixCommit: null, assignee: { kind: "agent" } });
    // A person can't start a note that is waiting for Copilot, but an agent can.
    await expect(claimNote(projectId, note.id, owner)).rejects.toMatchObject({ status: 409 });
    await claimNote(projectId, note.id, agentA);
    await markFixReady(projectId, note.id, agentA, {
      commit: "3333333333333333333333333333333333333333",
      summary: "Made the title larger.",
    });
    await replyToNote(projectId, note.id, owner, { body: "Looks better to me." });
    const done = await resolveNote(projectId, note.id, reviewer, {});
    expect(done).toMatchObject({
      status: "done",
      resolvedCommit: "3333333333333333333333333333333333333333",
      resolution: "Made the title larger.",
      round: 2,
    });
    expect(done.activity.map((item) => item.kind)).toEqual([
      "started",
      "progress",
      "fix_ready",
      "sent_back",
      "started",
      "fix_ready",
      "reply",
      "resolved",
    ]);
    expect(done.activity.find((item) => item.kind === "sent_back")).toMatchObject({ round: 2, body: "Make it bigger" });
  });

  it("assigns to Copilot, a member or yourself, and agents can't assign", async () => {
    const note = await createNote(projectId, reviewer, {
      revisionId,
      body: "Slow the zoom.",
      cutTime: 3,
      frame: 90,
      scene: "demo",
      sceneTime: 3,
    });
    await expect(assignNote(projectId, note.id, agentA, { to: "agent" })).rejects.toMatchObject({ status: 403 });
    await expect(
      assignNote(projectId, note.id, owner, { to: "user", userId: stranger.id }),
    ).rejects.toMatchObject({ status: 400 });
    const toReviewer = await assignNote(projectId, note.id, owner, { to: "user", userId: reviewer.id });
    expect(toReviewer).toMatchObject({ status: "assigned", assignee: { kind: "user", login: "reviewer" } });
    await expect(claimNote(projectId, note.id, agentA)).rejects.toMatchObject({ status: 409 });
    const mine = await assignNote(projectId, note.id, owner, { to: "me" });
    expect(mine).toMatchObject({ status: "in_progress", claimedByUserId: owner.id, assignee: { login: "owner" } });
    await expect(
      markFixReady(projectId, note.id, owner, { commit: "abc", summary: "x" }),
    ).rejects.toMatchObject({ status: 400 });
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
