import { randomBytes } from "node:crypto";
import { and, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { constantTimeEqual, tokenHash } from "@/server/crypto";
import { getDb, schema } from "@/server/db";
import { autoRender, renderRunner } from "@/server/env";
import { appendEvent, recordEvent } from "@/server/events";
import { HttpError, requireRevision, type Actor } from "@/server/http";
import { id } from "@/server/ids";
import { launchRender } from "@/server/render-runner";
import { listRepoFiles } from "@/server/repo-files";
import { beginVideoUpload, completeVideoUpload } from "@/server/videos";

type Render = typeof schema.renders.$inferSelect;
type Project = typeof schema.projects.$inferSelect;

/** A running render that hasn't checked in for this long has died. */
export const RENDER_HEARTBEAT_MS = 5 * 60_000;
/** A render no machine has picked up after this long never will be. */
export const RENDER_QUEUE_MS = 10 * 60_000;
/** No render takes this long; one that does is stuck even if its machine still checks in. */
export const RENDER_MAX_MS = 3 * 60 * 60_000;
const MAX_LOG = 16_000;
const MAX_CAPTIONS = 2 * 1024 * 1024;

export function publicRender(render: Render) {
  return {
    id: render.id,
    state: render.state,
    stage: render.stage,
    progress: render.progress,
    error: render.error,
    cutId: render.cutId,
    revisionId: render.revisionId,
    createdAt: render.createdAt,
    startedAt: render.startedAt,
    finishedAt: render.finishedAt,
  };
}

export type PublicRender = ReturnType<typeof publicRender>;

function tail(log: string | undefined | null): string | null {
  if (!log) return null;
  return log.length > MAX_LOG ? log.slice(-MAX_LOG) : log;
}

function isUniqueViolation(error: unknown): boolean {
  for (let current = error; current && typeof current === "object"; ) {
    if ((current as { code?: string }).code === "23505") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/** Ends renders whose machine stopped checking in, so the project can render again. */
export async function failStaleRenders(projectId?: string, now = new Date()): Promise<number> {
  const db = await getDb();
  const heartbeatCutoff = new Date(now.getTime() - RENDER_HEARTBEAT_MS);
  const queueCutoff = new Date(now.getTime() - RENDER_QUEUE_MS);
  const maxCutoff = new Date(now.getTime() - RENDER_MAX_MS);
  const stale = await db
    .update(schema.renders)
    .set({
      state: "failed",
      tokenHash: null,
      finishedAt: now,
      error: sql`case
        when ${schema.renders.state} = 'queued' then 'The render machine didn''t start. Try again.'
        when ${schema.renders.startedAt} < ${maxCutoff} then 'The render took too long and was stopped'
        else 'The render stopped responding' end`,
    })
    .where(
      and(
        projectId ? eq(schema.renders.projectId, projectId) : undefined,
        or(
          and(eq(schema.renders.state, "queued"), lt(schema.renders.createdAt, queueCutoff)),
          and(
            eq(schema.renders.state, "running"),
            or(
              lt(schema.renders.heartbeatAt, heartbeatCutoff),
              and(isNull(schema.renders.heartbeatAt), lt(schema.renders.startedAt, heartbeatCutoff)),
              lt(schema.renders.startedAt, maxCutoff),
            ),
          ),
        ),
      ),
    )
    .returning();
  for (const projectId of new Set(stale.map((render) => render.projectId))) void renderLatest(projectId);
  return stale.length;
}

export async function latestRender(projectId: string): Promise<PublicRender | null> {
  await failStaleRenders(projectId);
  const db = await getDb();
  const [render] = await db
    .select()
    .from(schema.renders)
    .where(eq(schema.renders.projectId, projectId))
    .orderBy(desc(schema.renders.createdAt))
    .limit(1);
  return render ? publicRender(render) : null;
}

/** Queues an MP4 render of a revision (the active one by default) and starts a machine for it. */
export async function startRender(
  project: Project,
  actor: Pick<Actor, "id">,
  revisionId?: string | null,
): Promise<PublicRender> {
  if (renderRunner() === "off") throw new HttpError(503, "Rendering isn't set up on this server");
  if (project.kind !== "live" || !project.repoOwner) {
    throw new HttpError(400, "Only projects linked to a repository can render");
  }
  const chosen = revisionId ?? project.activeRevisionId;
  if (!chosen) throw new HttpError(409, "Publish a version before rendering");
  const revision = await requireRevision(project.id, chosen);
  await failStaleRenders(project.id);
  const token = `pfr_${randomBytes(32).toString("base64url")}`;
  const db = await getDb();
  let render: Render;
  try {
    [render] = await db
      .insert(schema.renders)
      .values({
        id: id("render"),
        projectId: project.id,
        revisionId: revision.id,
        sha: revision.sha,
        requestedBy: actor.id,
        tokenHash: tokenHash(token),
      })
      .returning();
  } catch (error) {
    if (isUniqueViolation(error)) throw new HttpError(409, "A render is already running");
    throw error;
  }
  try {
    await launchRender({ renderId: render.id, token });
  } catch (error) {
    const message = error instanceof HttpError ? error.message : "Couldn't start a render machine";
    console.error("[render] launch failed", error);
    await endRender(render.id, { state: "failed", error: message });
    throw new HttpError(503, message);
  }
  await recordEvent({
    projectId: project.id,
    type: "render.started",
    actorId: actor.id,
    payload: { renderId: render.id, revisionId: revision.id },
  });
  return publicRender(render);
}

/**
 * Renders an MP4 of the project's active version when it has none yet, so the newest MP4 is
 * never older than the preview. Skips a version that already had a render, even a failed one,
 * so a broken version doesn't loop; Render MP4 retries it. Never throws.
 */
export async function renderLatest(projectId: string): Promise<PublicRender | null> {
  if (!autoRender()) return null;
  try {
    const db = await getDb();
    const [project] = await db
      .select()
      .from(schema.projects)
      .where(eq(schema.projects.id, projectId))
      .limit(1);
    const active = project?.activeRevisionId;
    if (!project || !active || project.kind !== "live" || !project.repoOwner) return null;
    const [cut] = await db
      .select({ id: schema.videoCuts.id })
      .from(schema.videoCuts)
      .where(and(eq(schema.videoCuts.projectId, projectId), eq(schema.videoCuts.revisionId, active)))
      .limit(1);
    const [tried] = await db
      .select({ id: schema.renders.id })
      .from(schema.renders)
      .where(and(eq(schema.renders.projectId, projectId), eq(schema.renders.revisionId, active)))
      .limit(1);
    if (cut || tried) return null;
    // The owner asks for it, as if they had pressed Render MP4. One already running for an older
    // version gets a 409 here; this runs again when that one ends.
    return await startRender(project, { id: project.ownerId }, active);
  } catch (error) {
    if (!(error instanceof HttpError && error.status === 409)) {
      console.warn("[render] couldn't start the automatic render", projectId, (error as Error).message);
    }
    return null;
  }
}

async function endRender(
  renderId: string,
  values: { state: "done" | "failed"; error?: string | null; log?: string | null; cutId?: string | null },
) {
  const db = await getDb();
  const [render] = await db
    .update(schema.renders)
    .set({
      ...values,
      stage: values.state === "done" ? "Done" : "Failed",
      progress: values.state === "done" ? 1 : undefined,
      tokenHash: null,
      finishedAt: new Date(),
    })
    .where(and(eq(schema.renders.id, renderId), inArray(schema.renders.state, ["queued", "running"])))
    .returning();
  return render ?? null;
}

/** The render a worker's one-time token belongs to, while that render is still going. */
export async function authorizeRender(renderId: string, request: Request): Promise<Render> {
  const header = request.headers.get("authorization") ?? "";
  const token = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  const db = await getDb();
  const [render] = token.startsWith("pfr_")
    ? await db.select().from(schema.renders).where(eq(schema.renders.id, renderId)).limit(1)
    : [];
  if (
    !render?.tokenHash ||
    !constantTimeEqual(render.tokenHash, tokenHash(token)) ||
    (render.state !== "queued" && render.state !== "running")
  ) {
    throw new HttpError(401, "This render token isn't valid");
  }
  return render;
}

export async function renderProject(render: Render): Promise<Project> {
  const db = await getDb();
  const [project] = await db
    .select()
    .from(schema.projects)
    .where(eq(schema.projects.id, render.projectId))
    .limit(1);
  if (!project) throw new HttpError(404, "Project not found");
  return project;
}

/** A machine picks up the render: it gets the commit and the files to fetch. */
export async function claimRender(render: Render) {
  const db = await getDb();
  const now = new Date();
  const [claimed] = await db
    .update(schema.renders)
    .set({ state: "running", stage: "Starting", startedAt: now, heartbeatAt: now })
    .where(and(eq(schema.renders.id, render.id), eq(schema.renders.state, "queued")))
    .returning();
  if (!claimed) throw new HttpError(409, "This render was already started");
  const project = await renderProject(render);
  try {
    const files = await listRepoFiles(project, render.sha);
    return { sha: render.sha, title: project.title, files };
  } catch (error) {
    await endRender(render.id, {
      state: "failed",
      error: error instanceof HttpError ? error.message : "Couldn't list the project's files",
    });
    throw error;
  }
}

function requireRunning(render: Render) {
  if (render.state !== "running") throw new HttpError(409, "Start the render first");
}

export async function reportRenderProgress(
  render: Render,
  input: { stage: string; progress: number; log?: string },
) {
  requireRunning(render);
  const db = await getDb();
  const [updated] = await db
    .update(schema.renders)
    .set({
      stage: input.stage.slice(0, 120),
      progress: Math.min(1, Math.max(0, input.progress)),
      heartbeatAt: new Date(),
      ...(input.log === undefined ? {} : { log: tail(input.log) }),
    })
    .where(and(eq(schema.renders.id, render.id), eq(schema.renders.state, "running")))
    .returning();
  return { state: updated?.state ?? "failed" };
}

export async function beginRenderUpload(render: Render, input: { name: string; size: number }) {
  requireRunning(render);
  const started = await beginVideoUpload(
    render.projectId,
    { id: render.requestedBy },
    { revisionId: render.revisionId, name: input.name, mime: "video/mp4", size: input.size },
  );
  const db = await getDb();
  await db
    .update(schema.renders)
    .set({ uploadId: started.uploadId, heartbeatAt: new Date() })
    .where(eq(schema.renders.id, render.id));
  return started;
}

export async function finishRender(render: Render, input: { captions?: string; log?: string }) {
  requireRunning(render);
  if (!render.uploadId) throw new HttpError(409, "Upload the MP4 first");
  const captions = input.captions?.trim() ? input.captions : null;
  if (captions && Buffer.byteLength(captions) > MAX_CAPTIONS) {
    throw new HttpError(413, "Captions are too large");
  }
  const cut = await completeVideoUpload(render.projectId, render.uploadId);
  const db = await getDb();
  await db.transaction(async (tx) => {
    if (captions) {
      await tx.update(schema.videoCuts).set({ captions }).where(eq(schema.videoCuts.id, cut.id));
    }
    // The stale sweep may have failed this render while the upload was being completed.
    const finished = await tx
      .update(schema.renders)
      .set({
        state: "done",
        stage: "Done",
        progress: 1,
        cutId: cut.id,
        tokenHash: null,
        finishedAt: new Date(),
        ...(input.log === undefined ? {} : { log: tail(input.log) }),
      })
      .where(and(eq(schema.renders.id, render.id), eq(schema.renders.state, "running")))
      .returning();
    if (!finished.length) throw new HttpError(409, "Studio already stopped this render");
    await appendEvent(tx, {
      projectId: render.projectId,
      type: "render.done",
      actorId: render.requestedBy,
      payload: { renderId: render.id, cutId: cut.id },
    });
  });
  // A new version may have landed while this one rendered. The machine needn't wait for that.
  void renderLatest(render.projectId);
  return { cut: { ...cut, hasCaptions: Boolean(captions) } };
}

export async function failRender(render: Render, input: { error: string; log?: string }) {
  const ended = await endRender(render.id, {
    state: "failed",
    error: input.error.slice(0, 500),
    log: tail(input.log),
  });
  if (ended) {
    await recordEvent({
      projectId: render.projectId,
      type: "render.failed",
      actorId: render.requestedBy,
      payload: { renderId: render.id },
    });
    void renderLatest(render.projectId);
  }
}
