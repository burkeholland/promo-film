import { createHash } from "node:crypto";
import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import { HttpError, requireRevision, type Actor } from "@/server/http";
import { appendEvent } from "@/server/events";
import { id } from "@/server/ids";
import {
  getVideoStorage,
  MAX_VIDEO_BYTES,
  VIDEO_CHUNK_BYTES,
  VideoStorageError,
} from "@/server/video-storage";

export interface StartedVideoUpload {
  uploadId: string;
  chunkCount: number;
  chunkSize: number;
}

export class VideoError extends HttpError {
  constructor(status: number, message: string) {
    super(status, message);
  }
}

function cleanName(name: string): string {
  // The name is display text only (storage keys are IDs), so keep spaces and Unicode intact and
  // drop just path separators, control characters and characters Windows cannot save.
  const clean = Array.from(
    name
      .normalize("NFC")
      .replace(/[\u0000-\u001f\u007f\\/:*?"<>|]+/g, "-")
      .replace(/\s+/g, " ")
      .trim(),
  )
    .slice(0, 120)
    .join("")
    .trim();
  const stem = clean.replace(/\.[a-z0-9]{1,8}$/i, "") || "milestone";
  return `${stem}.mp4`;
}

function validMp4(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  );
}

export async function beginVideoUpload(
  projectId: string,
  actor: Pick<Actor, "id">,
  input: { revisionId: string | null; name: string; mime: string; size: number },
): Promise<StartedVideoUpload> {
  if (input.mime.split(";")[0].trim().toLowerCase() !== "video/mp4") {
    throw new VideoError(415, "Only MP4 milestone cuts are supported");
  }
  if (!Number.isSafeInteger(input.size) || input.size <= 0) {
    throw new VideoError(400, "Video file is empty");
  }
  if (input.size > MAX_VIDEO_BYTES) {
    throw new VideoError(413, "MP4s must be 250 MB or smaller");
  }
  let revisionId = input.revisionId;
  if (revisionId) await requireRevision(projectId, revisionId);
  else {
    const db = await getDb();
    const [project] = await db
      .select({ activeRevisionId: schema.projects.activeRevisionId })
      .from(schema.projects)
      .where(eq(schema.projects.id, projectId));
    revisionId = project?.activeRevisionId ?? null;
  }
  const uploadId = id("upload");
  const chunkCount = Math.ceil(input.size / VIDEO_CHUNK_BYTES);
  const db = await getDb();
  try {
    getVideoStorage();
  } catch {
    throw new VideoError(503, "Video storage is not configured");
  }
  await db.insert(schema.videoUploads).values({
    id: uploadId,
    projectId,
    revisionId,
    userId: actor.id,
    name: cleanName(input.name),
    mime: "video/mp4",
    size: input.size,
    chunkCount,
    storageKey: `cuts/${uploadId}`,
  });
  return { uploadId, chunkCount, chunkSize: VIDEO_CHUNK_BYTES };
}

function expectedPartSize(total: number, chunks: number, index: number): number {
  return index === chunks - 1 ? total - index * VIDEO_CHUNK_BYTES : VIDEO_CHUNK_BYTES;
}

export async function putVideoChunk(
  projectId: string,
  uploadId: string,
  index: number,
  bytes: Uint8Array,
) {
  const db = await getDb();
  await db.transaction(async (tx) => {
    const [upload] = await tx
      .select()
      .from(schema.videoUploads)
      .where(
        and(
          eq(schema.videoUploads.id, uploadId),
          eq(schema.videoUploads.projectId, projectId),
        ),
      )
      .for("update");
    if (!upload || upload.state !== "uploading") {
      throw new VideoError(404, "Video upload not found");
    }
    if (!Number.isInteger(index) || index < 0 || index >= upload.chunkCount) {
      throw new VideoError(400, "Invalid video chunk index");
    }
    if (bytes.byteLength !== expectedPartSize(upload.size, upload.chunkCount, index)) {
      throw new VideoError(400, "Video chunk has the wrong size");
    }
    if (index === 0 && !validMp4(bytes)) throw new VideoError(415, "File is not an MP4");
    const hash = createHash("sha256").update(bytes).digest("hex");
    await tx
      .insert(schema.videoUploadParts)
      .values({ uploadId, partIndex: index, size: bytes.byteLength, sha256: hash })
      .onConflictDoNothing({ target: [schema.videoUploadParts.uploadId, schema.videoUploadParts.partIndex] });
    const [part] = await tx
      .select()
      .from(schema.videoUploadParts)
      .where(
        and(
          eq(schema.videoUploadParts.uploadId, uploadId),
          eq(schema.videoUploadParts.partIndex, index),
        ),
      );
    if (!part || part.sha256 !== hash || part.size !== bytes.byteLength) {
      throw new VideoError(409, "This upload chunk was already sent with different contents");
    }
    try {
      await getVideoStorage().putChunk(upload.storageKey, index, bytes);
    } catch (error) {
      if (error instanceof VideoStorageError) throw new VideoError(503, error.message);
      throw error;
    }
  });
}

export async function completeVideoUpload(projectId: string, uploadId: string) {
  const db = await getDb();
  const [upload] = await db
    .update(schema.videoUploads)
    .set({ state: "completing" })
    .where(
      and(
        eq(schema.videoUploads.id, uploadId),
        eq(schema.videoUploads.projectId, projectId),
        eq(schema.videoUploads.state, "uploading"),
      ),
    )
    .returning();
  if (!upload) {
    const [existing] = await db
      .select()
      .from(schema.videoCuts)
      .where(and(eq(schema.videoCuts.id, uploadId), eq(schema.videoCuts.projectId, projectId)))
      .limit(1);
    if (existing) return publicCut(existing);
    throw new VideoError(409, "Video upload is missing or being finalized");
  }
  const reset = () =>
    db
      .update(schema.videoUploads)
      .set({ state: "uploading" })
      .where(eq(schema.videoUploads.id, uploadId));
  try {
    const parts = await db
      .select()
      .from(schema.videoUploadParts)
      .where(eq(schema.videoUploadParts.uploadId, uploadId))
      .orderBy(asc(schema.videoUploadParts.partIndex));
    if (
      parts.length !== upload.chunkCount ||
      parts.some(
        (part, index) =>
          part.partIndex !== index ||
          part.size !== expectedPartSize(upload.size, upload.chunkCount, index),
      )
    ) {
      throw new VideoError(409, "Video upload is incomplete");
    }
    await getVideoStorage().complete(upload.storageKey, upload.chunkCount, upload.size);
    await getVideoStorage().clearParts(upload.storageKey);
    await db.transaction(async (tx) => {
      await tx.insert(schema.videoCuts).values({
        id: upload.id,
        projectId: upload.projectId,
        revisionId: upload.revisionId,
        uploadedBy: upload.userId,
        name: upload.name,
        mime: upload.mime,
        size: upload.size,
        storageKey: upload.storageKey,
      });
      await tx.delete(schema.videoUploads).where(eq(schema.videoUploads.id, upload.id));
      await appendEvent(tx, {
        projectId,
        type: "cut.attached",
        actorId: upload.userId,
        payload: { cutId: upload.id, revisionId: upload.revisionId },
      });
    });
    return publicCut(upload);
  } catch (error) {
    await reset();
    if (error instanceof VideoStorageError) throw new VideoError(503, error.message);
    throw error;
  }
}

function publicCut(cut: {
  id: string;
  projectId: string;
  revisionId: string | null;
  name: string;
  mime: string;
  size: number;
}) {
  return {
    id: cut.id,
    projectId: cut.projectId,
    revisionId: cut.revisionId,
    name: cut.name,
    mime: cut.mime,
    size: cut.size,
    url: `/api/cuts/${cut.id}`,
  };
}

/** "Code Mode: Launch!" and 3 become "code-mode-launch-v3". */
export function cutFileBase(title: string, version: number): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/, "");
  return `${slug || "promo"}-v${version}`;
}

/** The file name a download gets: the project title and the cut's number, oldest first. */
export async function cutDownloadBase(cut: { id: string; projectId: string; createdAt: Date }) {
  const db = await getDb();
  const [project] = await db
    .select({ title: schema.projects.title })
    .from(schema.projects)
    .where(eq(schema.projects.id, cut.projectId))
    .limit(1);
  // Compare in SQL: a JS Date drops Postgres's microseconds, so the cut would miss itself.
  const vc = schema.videoCuts;
  const [{ count }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(vc)
    .where(
      and(
        eq(vc.projectId, cut.projectId),
        sql`(${vc.createdAt}, ${vc.id}) <= (select self.created_at, self.id from ${vc} as self where self.id = ${cut.id})`,
      ),
    );
  return cutFileBase(project?.title ?? "", Math.max(1, Number(count)));
}

export async function getVideoCut(cutId: string) {
  const db = await getDb();
  const [cut] = await db
    .select()
    .from(schema.videoCuts)
    .where(and(eq(schema.videoCuts.id, cutId), isNotNull(schema.videoCuts.storageKey)))
    .limit(1);
  return cut ?? null;
}
