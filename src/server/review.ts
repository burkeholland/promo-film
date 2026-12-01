import { and, desc, eq, gt, or } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/server/db";
import { commitExists } from "@/server/github";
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

export async function listNotes(projectId: string, status?: string) {
  const db = await getDb();
  const rows = await db
    .select({
      note: schema.notes,
      revision: { id: schema.revisions.id, sha: schema.revisions.sha },
      author: { id: schema.users.id, login: schema.users.login, name: schema.users.name },
    })
    .from(schema.notes)
    .innerJoin(schema.revisions, eq(schema.revisions.id, schema.notes.revisionId))
    .innerJoin(schema.users, eq(schema.users.id, schema.notes.authorId))
    .where(
      and(
        eq(schema.notes.projectId, projectId),
        status ? eq(schema.notes.status, status as "open" | "claimed" | "resolved") : undefined,
      ),
    )
    .orderBy(desc(schema.notes.createdAt));
  return rows.map(({ note, revision, author }) => ({
    ...note,
    revision,
    author,
  }));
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
  return note;
}

function agentName(actor: Actor): string {
  return actor.agent ? `${actor.agent} (${actor.login})` : actor.name ?? actor.login;
}

export async function claimNote(projectId: string, noteId: string, actor: Actor) {
  const db = await getDb();
  const [existing] = await db
    .select()
    .from(schema.notes)
    .where(and(eq(schema.notes.id, noteId), eq(schema.notes.projectId, projectId)))
    .limit(1);
  if (!existing) throw new HttpError(404, "Note not found");
  const name = agentName(actor);
  if (
    existing.status === "claimed" &&
    existing.claimedByUserId === actor.id &&
    existing.claimedBy === name
  ) {
    return getNote(projectId, noteId);
  }
  if (existing.status !== "open") {
    throw new HttpError(409, `Note is already ${existing.status}`, {
      claimedBy: existing.claimedBy,
    });
  }
  const [claimed] = await db
    .update(schema.notes)
    .set({
      status: "claimed",
      claimedBy: name,
      claimedByUserId: actor.id,
      claimedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(and(eq(schema.notes.id, noteId), eq(schema.notes.status, "open")))
    .returning();
  if (!claimed) throw new HttpError(409, "Note was just claimed by someone else");
  await appendEvent(db, {
    projectId,
    type: "note.claimed",
    actorId: actor.id,
    payload: { noteId, claimedBy: name },
  });
  return getNote(projectId, noteId);
}

export async function resolveNote(
  projectId: string,
  noteId: string,
  actor: Actor,
  input: { commit: string; reply: string },
) {
  const db = await getDb();
  const [row] = await db
    .select({ note: schema.notes, project: schema.projects })
    .from(schema.notes)
    .innerJoin(schema.projects, eq(schema.projects.id, schema.notes.projectId))
    .where(and(eq(schema.notes.id, noteId), eq(schema.notes.projectId, projectId)))
    .limit(1);
  if (!row) throw new HttpError(404, "Note not found");
  if (row.note.status === "resolved") return getNote(projectId, noteId);
  if (row.note.status === "claimed" && row.note.claimedByUserId !== actor.id) {
    throw new HttpError(409, `Note is claimed by ${row.note.claimedBy}`);
  }
  if (!/^[0-9a-f]{40}$/.test(input.commit.toLowerCase())) {
    throw new HttpError(400, "Resolution commit must be a full 40-character SHA");
  }
  if (
    row.project.kind === "live" &&
    !(await commitExists(actor, row.project, input.commit.toLowerCase()))
  ) {
    throw new HttpError(400, "Resolution commit is not in the linked repository");
  }
  const [resolved] = await db
    .update(schema.notes)
    .set({
      status: "resolved",
      claimedBy: row.note.claimedBy ?? agentName(actor),
      claimedByUserId: row.note.claimedByUserId ?? actor.id,
      resolvedByUserId: actor.id,
      resolvedCommit: input.commit.toLowerCase(),
      resolution: input.reply.trim(),
      resolvedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(schema.notes.id, noteId),
        eq(schema.notes.projectId, projectId),
        or(
          eq(schema.notes.status, "open"),
          and(eq(schema.notes.status, "claimed"), eq(schema.notes.claimedByUserId, actor.id)),
        ),
      ),
    )
    .returning();
  if (!resolved) throw new HttpError(409, "Note changed while it was being resolved");
  await appendEvent(db, {
    projectId,
    type: "note.resolved",
    actorId: actor.id,
    payload: { noteId, commit: input.commit.toLowerCase() },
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
