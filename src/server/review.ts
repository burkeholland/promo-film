import { and, asc, desc, eq, gt, inArray, isNull, ne } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema, type Database } from "@/server/db";
import { NOTE_STATUSES, type ActivityKind, type NoteStatus } from "@/server/db/schema";
import { commitRevision } from "@/server/github";
import { insertRevision } from "@/server/projects";
import { HttpError, requireRevision, type Actor } from "@/server/http";
import { appendEvent } from "@/server/events";
import { id } from "@/server/ids";

export const noteInputSchema = z.object({
  revisionId: z.string(),
  body: z.string().trim().min(1).max(4000),
  cutTime: z.number().finite().nonnegative().max(86_400),
  frame: z.number().int().nonnegative().max(10_000_000),
  scene: z.string().trim().min(1).max(160),
  sceneTime: z.number().finite().nonnegative().max(86_400),
});

export const captionInputSchema = z.object({
  revisionId: z.string(),
  before: z.string().max(4000),
  after: z.string().trim().min(1).max(4000),
  cutTime: z.number().finite().nonnegative().max(86_400),
  frame: z.number().int().nonnegative().max(10_000_000),
  scene: z.string().trim().min(1).max(160),
  sceneTime: z.number().finite().nonnegative().max(86_400),
});

export const AGENT_LABEL = "Copilot";

const statusList = NOTE_STATUSES as readonly string[];
export const isNoteStatus = (value: string): value is NoteStatus => statusList.includes(value);

export const assignInputSchema = z.object({
  to: z.enum(["agent", "me", "user"]),
  userId: z.string().max(200).optional(),
});
export const progressInputSchema = z.object({
  message: z.string().trim().min(1).max(300),
  percent: z.number().int().min(0).max(100).optional(),
});
export const fixReadyInputSchema = z.object({
  commit: z.string().trim(),
  summary: z.string().trim().min(1).max(1000),
});
export const sendBackInputSchema = assignInputSchema.extend({
  body: z.string().trim().min(1).max(4000),
});
export const replyInputSchema = z.object({ body: z.string().trim().min(1).max(4000) });
export const resolveInputSchema = z.object({ reply: z.string().trim().max(1000).optional() });

type NoteRow = typeof schema.notes.$inferSelect;
type Executor = Parameters<Parameters<Database["transaction"]>[0]>[0] | Database;

function workerName(actor: Actor): string {
  return actor.agent ? `${actor.agent} (${actor.login})` : actor.name ?? actor.login;
}

const isWorker = (note: NoteRow, actor: Actor) =>
  note.status === "in_progress" &&
  note.claimedByUserId === actor.id &&
  note.claimedBy === workerName(actor);

const userLabel = (user: { login: string; name: string | null }) => user.name || user.login;

export async function listNotes(projectId: string, status?: string) {
  const db = await getDb();
  const rows = await db
    .select({
      note: schema.notes,
      revision: { id: schema.revisions.id, sha: schema.revisions.sha },
      author: { id: schema.users.id, login: schema.users.login, name: schema.users.name, image: schema.users.image },
    })
    .from(schema.notes)
    .innerJoin(schema.revisions, eq(schema.revisions.id, schema.notes.revisionId))
    .innerJoin(schema.users, eq(schema.users.id, schema.notes.authorId))
    .where(
      and(
        eq(schema.notes.projectId, projectId),
        status && isNoteStatus(status) ? eq(schema.notes.status, status) : undefined,
      ),
    )
    .orderBy(desc(schema.notes.createdAt));
  const assigneeIds = [
    ...new Set(rows.map(({ note }) => note.assigneeUserId).filter((value): value is string => !!value)),
  ];
  const assignees = assigneeIds.length
    ? await db
        .select({ id: schema.users.id, login: schema.users.login, name: schema.users.name, image: schema.users.image })
        .from(schema.users)
        .where(inArray(schema.users.id, assigneeIds))
    : [];
  const byId = new Map(assignees.map((user) => [user.id, user]));
  return rows.map(({ note, revision, author }) => {
    const user = note.assigneeUserId ? byId.get(note.assigneeUserId) : undefined;
    return {
      ...note,
      revision,
      author,
      assignee:
        note.assigneeKind === "agent"
          ? { kind: "agent" as const, id: null, login: null, name: AGENT_LABEL, image: null }
          : user
            ? { kind: "user" as const, id: user.id, login: user.login, name: userLabel(user), image: user.image }
            : null,
    };
  });
}

export async function listActivity(projectId: string, noteId?: string) {
  const db = await getDb();
  return db
    .select({
      id: schema.noteActivity.id,
      noteId: schema.noteActivity.noteId,
      kind: schema.noteActivity.kind,
      actorId: schema.noteActivity.actorId,
      actorName: schema.noteActivity.actorName,
      agent: schema.noteActivity.agent,
      round: schema.noteActivity.round,
      body: schema.noteActivity.body,
      data: schema.noteActivity.data,
      createdAt: schema.noteActivity.createdAt,
      actorLogin: schema.users.login,
      actorImage: schema.users.image,
    })
    .from(schema.noteActivity)
    .leftJoin(schema.users, eq(schema.users.id, schema.noteActivity.actorId))
    .where(
      and(
        eq(schema.noteActivity.projectId, projectId),
        noteId ? eq(schema.noteActivity.noteId, noteId) : undefined,
      ),
    )
    .orderBy(asc(schema.noteActivity.seq));
}

export async function createNote(
  projectId: string,
  actor: Actor,
  input: z.infer<typeof noteInputSchema>,
) {
  await requireRevision(projectId, input.revisionId);
  const noteId = id("note");
  const db = await getDb();
  await db.transaction(async (tx) => {
    await tx.insert(schema.notes).values({
      id: noteId,
      projectId,
      authorId: actor.id,
      ...input,
    });
    await appendEvent(tx, {
      projectId,
      type: "note.created",
      actorId: actor.id,
      payload: { noteId, revisionId: input.revisionId, frame: input.frame },
    });
  });
  return getNote(projectId, noteId);
}

export async function getNote(projectId: string, noteId: string) {
  const [note] = await listNotes(projectId).then((notes) =>
    notes.filter((candidate) => candidate.id === noteId),
  );
  if (!note) throw new HttpError(404, "Note not found");
  return { ...note, activity: await listActivity(projectId, noteId) };
}

async function loadNote(projectId: string, noteId: string) {
  const db = await getDb();
  const [row] = await db
    .select({ note: schema.notes, project: schema.projects })
    .from(schema.notes)
    .innerJoin(schema.projects, eq(schema.projects.id, schema.notes.projectId))
    .where(and(eq(schema.notes.id, noteId), eq(schema.notes.projectId, projectId)))
    .limit(1);
  if (!row) throw new HttpError(404, "Note not found");
  return row;
}

async function record(
  executor: Executor,
  note: NoteRow,
  actor: Actor,
  kind: ActivityKind,
  values: { body?: string | null; data?: Record<string, unknown>; round?: number } = {},
) {
  await executor.insert(schema.noteActivity).values({
    id: id("act"),
    noteId: note.id,
    projectId: note.projectId,
    kind,
    actorId: actor.id,
    actorName: workerName(actor),
    agent: !!actor.agent,
    round: values.round ?? note.round,
    body: values.body ?? null,
    data: values.data ?? {},
  });
  await appendEvent(executor, {
    projectId: note.projectId,
    type: `note.${kind}`,
    actorId: actor.id,
    payload: { noteId: note.id, ...(values.data ?? {}) },
  });
}

function busyMessage(note: NoteRow): string {
  switch (note.status) {
    case "in_progress":
      return `${note.claimedBy ?? "Someone"} is working on this note`;
    case "assigned":
      return note.assigneeKind === "agent"
        ? `This note is assigned to ${AGENT_LABEL}`
        : "This note is assigned to someone else";
    case "ready":
      return "A fix is ready. The author checks it or sends it back.";
    case "done":
      return "This note is done";
    default:
      return "This note changed. Reload and try again.";
  }
}

const humanOnly = (actor: Actor, what: string) => {
  if (actor.agent) throw new HttpError(403, `Agents can't ${what}. A person on the project does this.`);
};

/** Resolves an assignment target. "me" assigns the caller and starts the work at once. */
async function assignment(
  projectId: string,
  actor: Actor,
  input: z.infer<typeof assignInputSchema>,
): Promise<{ values: Partial<NoteRow>; label: string; self: boolean }> {
  const now = new Date();
  const working = {
    status: "in_progress" as const,
    assigneeKind: "user" as const,
    assigneeUserId: actor.id,
    claimedBy: workerName(actor),
    claimedByUserId: actor.id,
    claimedAt: now,
  };
  if (input.to === "me" || (input.to === "user" && input.userId === actor.id)) {
    return { values: working, label: userLabel(actor), self: true };
  }
  const idle = { claimedBy: null, claimedByUserId: null, claimedAt: null, status: "assigned" as const };
  if (input.to === "agent") {
    return { values: { ...idle, assigneeKind: "agent", assigneeUserId: null }, label: AGENT_LABEL, self: false };
  }
  if (!input.userId) throw new HttpError(400, "Pick someone to assign");
  const db = await getDb();
  const [member] = await db
    .select({ id: schema.users.id, login: schema.users.login, name: schema.users.name })
    .from(schema.projectMembers)
    .innerJoin(schema.users, eq(schema.users.id, schema.projectMembers.userId))
    .where(and(eq(schema.projectMembers.projectId, projectId), eq(schema.projectMembers.userId, input.userId)))
    .limit(1);
  if (!member) throw new HttpError(400, "That person is not on this project");
  return {
    values: { ...idle, assigneeKind: "user", assigneeUserId: member.id },
    label: userLabel(member),
    self: false,
  };
}

export async function assignNote(
  projectId: string,
  noteId: string,
  actor: Actor,
  input: z.infer<typeof assignInputSchema>,
) {
  humanOnly(actor, "assign notes");
  const { note } = await loadNote(projectId, noteId);
  if (note.status === "done" || note.status === "ready") throw new HttpError(409, busyMessage(note));
  const target = await assignment(projectId, actor, input);
  const db = await getDb();
  await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(schema.notes)
      .set({ ...target.values, progress: null, progressPct: null, updatedAt: new Date() })
      .where(and(eq(schema.notes.id, noteId), eq(schema.notes.status, note.status)))
      .returning();
    if (!updated) throw new HttpError(409, "This note just changed. Try again.");
    await record(tx, updated, actor, target.self ? "started" : "assigned", {
      data: { assignee: target.label, assigneeKind: target.values.assigneeKind, self: target.self },
    });
  });
  return getNote(projectId, noteId);
}

/** Starts work on a note. Agents take open notes or notes given to Copilot; people take open notes or their own. */
export async function claimNote(projectId: string, noteId: string, actor: Actor) {
  const { note } = await loadNote(projectId, noteId);
  if (isWorker(note, actor)) return getNote(projectId, noteId);
  const mine =
    note.status === "open" ||
    (note.status === "assigned" &&
      (actor.agent ? note.assigneeKind === "agent" : note.assigneeUserId === actor.id));
  if (!mine) throw new HttpError(409, busyMessage(note), { claimedBy: note.claimedBy });
  const db = await getDb();
  await db.transaction(async (tx) => {
    const [claimed] = await tx
      .update(schema.notes)
      .set({
        status: "in_progress",
        claimedBy: workerName(actor),
        claimedByUserId: actor.id,
        claimedAt: new Date(),
        assigneeKind: actor.agent ? "agent" : "user",
        assigneeUserId: actor.agent ? null : actor.id,
        progress: null,
        progressPct: null,
        updatedAt: new Date(),
      })
      .where(and(eq(schema.notes.id, noteId), eq(schema.notes.status, note.status), isNull(schema.notes.claimedByUserId)))
      .returning();
    if (!claimed) throw new HttpError(409, "Someone else just started this note");
    await record(tx, claimed, actor, "started");
  });
  return getNote(projectId, noteId);
}

function requireWorker(note: NoteRow, actor: Actor) {
  if (isWorker(note, actor)) return;
  if (note.status === "open" || (note.status === "assigned" && !note.claimedByUserId)) {
    throw new HttpError(409, "Start the note first (claim_note)");
  }
  throw new HttpError(409, busyMessage(note));
}

export async function postProgress(
  projectId: string,
  noteId: string,
  actor: Actor,
  input: z.infer<typeof progressInputSchema>,
) {
  const { note } = await loadNote(projectId, noteId);
  requireWorker(note, actor);
  const db = await getDb();
  await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(schema.notes)
      .set({ progress: input.message, progressPct: input.percent ?? null, updatedAt: new Date() })
      .where(and(eq(schema.notes.id, noteId), eq(schema.notes.status, "in_progress"), eq(schema.notes.claimedByUserId, actor.id)))
      .returning();
    if (!updated) throw new HttpError(409, "This note just changed");
    await record(tx, updated, actor, "progress", {
      body: input.message,
      data: input.percent === undefined ? {} : { percent: input.percent },
    });
  });
  return getNote(projectId, noteId);
}

export async function markFixReady(
  projectId: string,
  noteId: string,
  actor: Actor,
  input: z.infer<typeof fixReadyInputSchema>,
) {
  const { note, project } = await loadNote(projectId, noteId);
  requireWorker(note, actor);
  const commit = input.commit.toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(commit)) {
    throw new HttpError(400, "The fix commit must be a full 40-character SHA");
  }
  let fixRevisionId: string | null = null;
  if (project.kind === "live") {
    const revision = await commitRevision(actor, project, commit);
    if (!revision) throw new HttpError(400, "That commit is not in the linked repository. Push it first.");
    const stored = await insertRevision(projectId, { ...revision, message: revision.message ?? input.summary });
    fixRevisionId = stored.id;
  }
  const db = await getDb();
  await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(schema.notes)
      .set({
        status: "ready",
        fixCommit: commit,
        fixRevisionId,
        fixSummary: input.summary,
        fixReadyAt: new Date(),
        progress: null,
        progressPct: null,
        updatedAt: new Date(),
      })
      .where(and(eq(schema.notes.id, noteId), eq(schema.notes.status, "in_progress"), eq(schema.notes.claimedByUserId, actor.id)))
      .returning();
    if (!updated) throw new HttpError(409, "This note just changed");
    await record(tx, updated, actor, "fix_ready", {
      body: input.summary,
      data: { commit, revisionId: fixRevisionId },
    });
  });
  return getNote(projectId, noteId);
}

export async function sendBackNote(
  projectId: string,
  noteId: string,
  actor: Actor,
  input: z.infer<typeof sendBackInputSchema>,
) {
  humanOnly(actor, "send a fix back");
  const { note } = await loadNote(projectId, noteId);
  if (note.status !== "ready") throw new HttpError(409, "Only a fix that is ready to check can be sent back");
  const target = await assignment(projectId, actor, input);
  const db = await getDb();
  await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(schema.notes)
      .set({
        ...target.values,
        round: note.round + 1,
        fixCommit: null,
        fixRevisionId: null,
        fixSummary: null,
        fixReadyAt: null,
        progress: null,
        progressPct: null,
        updatedAt: new Date(),
      })
      .where(and(eq(schema.notes.id, noteId), eq(schema.notes.status, "ready")))
      .returning();
    if (!updated) throw new HttpError(409, "This note just changed");
    await record(tx, updated, actor, "sent_back", {
      body: input.body,
      round: updated.round,
      data: { assignee: target.label, assigneeKind: target.values.assigneeKind, self: target.self, commit: note.fixCommit },
    });
  });
  return getNote(projectId, noteId);
}

/** Only the person who wrote a note says it is done. */
export async function resolveNote(
  projectId: string,
  noteId: string,
  actor: Actor,
  input: z.infer<typeof resolveInputSchema> = {},
) {
  if (actor.agent) {
    throw new HttpError(403, "Agents can't resolve notes. Call mark_fix_ready and the note's author checks it.");
  }
  const { note } = await loadNote(projectId, noteId);
  if (note.authorId !== actor.id) throw new HttpError(403, "Only the note's author can resolve it");
  if (note.status === "done") return getNote(projectId, noteId);
  const db = await getDb();
  await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(schema.notes)
      .set({
        status: "done",
        resolvedByUserId: actor.id,
        resolvedCommit: note.fixCommit,
        resolution: input.reply || note.fixSummary,
        resolvedAt: new Date(),
        progress: null,
        progressPct: null,
        updatedAt: new Date(),
      })
      .where(and(eq(schema.notes.id, noteId), ne(schema.notes.status, "done")))
      .returning();
    if (!updated) throw new HttpError(409, "This note just changed");
    await record(tx, updated, actor, "resolved", {
      body: input.reply || null,
      data: { commit: note.fixCommit },
    });
  });
  return getNote(projectId, noteId);
}

export async function replyToNote(
  projectId: string,
  noteId: string,
  actor: Actor,
  input: z.infer<typeof replyInputSchema>,
) {
  const { note } = await loadNote(projectId, noteId);
  const db = await getDb();
  await db.transaction(async (tx) => {
    await record(tx, note, actor, "reply", { body: input.body });
    await tx.update(schema.notes).set({ updatedAt: new Date() }).where(eq(schema.notes.id, noteId));
  });
  return getNote(projectId, noteId);
}

export async function listCaptionEdits(projectId: string) {
  const db = await getDb();
  return db
    .select({
      edit: schema.captionEdits,
      revision: { id: schema.revisions.id, sha: schema.revisions.sha },
      author: { id: schema.users.id, login: schema.users.login, name: schema.users.name },
    })
    .from(schema.captionEdits)
    .innerJoin(schema.revisions, eq(schema.revisions.id, schema.captionEdits.revisionId))
    .innerJoin(schema.users, eq(schema.users.id, schema.captionEdits.authorId))
    .where(eq(schema.captionEdits.projectId, projectId))
    .orderBy(desc(schema.captionEdits.createdAt));
}

export async function createCaptionEdit(
  projectId: string,
  actor: Actor,
  input: z.infer<typeof captionInputSchema>,
) {
  await requireRevision(projectId, input.revisionId);
  const editId = id("cap");
  const db = await getDb();
  await db.transaction(async (tx) => {
    await tx.insert(schema.captionEdits).values({
      id: editId,
      projectId,
      authorId: actor.id,
      ...input,
    });
    await appendEvent(tx, {
      projectId,
      type: "caption.edited",
      actorId: actor.id,
      payload: { captionEditId: editId, revisionId: input.revisionId, frame: input.frame },
    });
  });
  const [created] = (await listCaptionEdits(projectId)).filter(
    (row) => row.edit.id === editId,
  );
  return created;
}

export async function heartbeat(
  projectId: string,
  actor: Actor,
  input: { sessionId: string; revisionId: string; cutTime: number },
) {
  await requireRevision(projectId, input.revisionId);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 30_000);
  const db = await getDb();
  await db
    .insert(schema.presence)
    .values({
      projectId,
      userId: actor.id,
      sessionId: input.sessionId.slice(0, 100),
      revisionId: input.revisionId,
      cutTime: input.cutTime,
      seenAt: now,
      expiresAt,
    })
    .onConflictDoUpdate({
      target: [
        schema.presence.projectId,
        schema.presence.userId,
        schema.presence.sessionId,
      ],
      set: {
        revisionId: input.revisionId,
        cutTime: input.cutTime,
        seenAt: now,
        expiresAt,
      },
    });
  return listPresence(projectId);
}

export async function listPresence(projectId: string) {
  const db = await getDb();
  return db
    .select({
      userId: schema.users.id,
      login: schema.users.login,
      name: schema.users.name,
      image: schema.users.image,
      sessionId: schema.presence.sessionId,
      revisionId: schema.presence.revisionId,
      cutTime: schema.presence.cutTime,
      seenAt: schema.presence.seenAt,
    })
    .from(schema.presence)
    .innerJoin(schema.users, eq(schema.users.id, schema.presence.userId))
    .where(
      and(eq(schema.presence.projectId, projectId), gt(schema.presence.expiresAt, new Date())),
    )
    .orderBy(schema.users.login, schema.presence.sessionId);
}
