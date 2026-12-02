import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import { appendEvent } from "@/server/events";
import { mimeFor, normalizePreviewPath } from "@/server/github";
import { HttpError, type Actor } from "@/server/http";
import { id } from "@/server/ids";
import {
  getVideoStorage,
  MAX_VIDEO_BYTES,
  VIDEO_CHUNK_BYTES,
  VideoStorageError,
} from "@/server/video-storage";

const ASSET_PATH = /^assets\/(?:video|sounds)\/.+$/;

export function publicAsset(asset: typeof schema.projectAssets.$inferSelect) {
  return {
    id: asset.id,
    path: asset.path,
    mime: asset.mime,
    size: asset.size,
    sha256: asset.sha256,
    createdAt: asset.createdAt,
  };
}

export async function listProjectAssets(projectId: string) {
  const db = await getDb();
  const rows = await db
    .select()
    .from(schema.projectAssets)
    .where(eq(schema.projectAssets.projectId, projectId))
    .orderBy(schema.projectAssets.path);
  return rows.map(publicAsset);
}

/**
 * Stores media that is not in Git (an ignored or oversized recording) for the live preview.
 * The body streams to storage in fixed chunks, so a large file is never held in memory.
 */
export async function uploadProjectAsset(
  projectId: string,
  actor: Actor,
  rawPath: string,
  body: ReadableStream<Uint8Array>,
  expectedSize?: number,
) {
  const assetPath = normalizePreviewPath(rawPath);
  if (!ASSET_PATH.test(assetPath)) {
    throw new HttpError(400, "Assets must live under assets/video/ or assets/sounds/");
  }
  let storage;
  try {
    storage = getVideoStorage();
  } catch {
    throw new HttpError(503, "Video storage is not configured");
  }
  const assetId = id("asset");
  const storageKey = `assets/${assetId}`;
  const hash = createHash("sha256");
  const reader = body.getReader();
  let buffer = new Uint8Array(VIDEO_CHUNK_BYTES);
  let filled = 0;
  let size = 0;
  let chunks = 0;
  const flush = async () => {
    if (!filled) return;
    await storage.putChunk(storageKey, chunks, buffer.slice(0, filled));
    chunks += 1;
    filled = 0;
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_VIDEO_BYTES) throw new HttpError(413, "Assets must be 250 MB or smaller");
      hash.update(value);
      let offset = 0;
      while (offset < value.byteLength) {
        const take = Math.min(VIDEO_CHUNK_BYTES - filled, value.byteLength - offset);
        buffer.set(value.subarray(offset, offset + take), filled);
        filled += take;
        offset += take;
        if (filled === VIDEO_CHUNK_BYTES) await flush();
      }
    }
    await flush();
    if (!size) throw new HttpError(400, "Asset is empty");
    if (expectedSize !== undefined && size !== expectedSize) {
      throw new HttpError(400, `Received ${size} bytes but Content-Length was ${expectedSize}`);
    }
    const mime = mimeFor(assetPath);
    await storage.complete(storageKey, chunks, size, mime);
    await storage.clearParts(storageKey);
    const sha256 = hash.digest("hex");
    const db = await getDb();
    const replaced = await db.transaction(async (tx) => {
      const [previous] = await tx
        .select({ storageKey: schema.projectAssets.storageKey })
        .from(schema.projectAssets)
        .where(
          and(
            eq(schema.projectAssets.projectId, projectId),
            eq(schema.projectAssets.path, assetPath),
          ),
        )
        .for("update");
      if (previous) {
        await tx
          .delete(schema.projectAssets)
          .where(
            and(
              eq(schema.projectAssets.projectId, projectId),
              eq(schema.projectAssets.path, assetPath),
            ),
          );
      }
      await tx.insert(schema.projectAssets).values({
        id: assetId,
        projectId,
        path: assetPath,
        mime,
        size,
        sha256,
        storageKey,
        uploadedBy: actor.id,
      });
      await appendEvent(tx, {
        projectId,
        type: "asset.uploaded",
        actorId: actor.id,
        payload: { assetId, path: assetPath, size, sha256 },
      });
      return previous?.storageKey ?? null;
    });
    if (replaced) await storage.discard(replaced).catch(() => undefined);
    const [asset] = await db
      .select()
      .from(schema.projectAssets)
      .where(eq(schema.projectAssets.id, assetId));
    return publicAsset(asset);
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    await storage.discard(storageKey).catch(() => undefined);
    if (error instanceof VideoStorageError) throw new HttpError(503, error.message);
    throw error;
  } finally {
    buffer = new Uint8Array(0);
  }
}
