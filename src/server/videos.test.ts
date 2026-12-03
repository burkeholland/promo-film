import { readFile } from "node:fs/promises";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, getDb, schema } from "@/server/db";
import { createProject } from "@/server/projects";
import { beginVideoUpload, completeVideoUpload, putVideoChunk } from "@/server/videos";
import type { Actor } from "@/server/http";

describe("milestone upload storage", () => {
  const actor: Actor = {
    id: "video-owner",
    login: "video-owner",
    name: "Video owner",
    image: null,
    agent: null,
    tokenId: null,
    scope: null,
    projectIds: null,
    siteRole: "creator",
  };
  let projectId = "";
  let revisionId = "";

  beforeAll(async () => {
    const db = await getDb();
    await db.insert(schema.users).values({
      id: actor.id,
      githubId: "github-video-owner",
      login: actor.login,
      name: actor.name,
    });
    const project = await createProject(actor, {
      title: "Video test",
      kind: "upload",
    });
    projectId = project.id;
    revisionId = project.activeRevisionId!;
  });

  afterAll(async () => closeDb());

  it("validates, stores, and attaches an MP4 without writing bytes to PostgreSQL", async () => {
    const bytes = await readFile(path.join(process.cwd(), "testdata", "milestone.mp4"));
    const upload = await beginVideoUpload(projectId, actor, {
      revisionId,
      name: "milestone.mp4",
      mime: "video/mp4",
      size: bytes.byteLength,
    });
    await putVideoChunk(projectId, upload.uploadId, 0, bytes);
    const cut = await completeVideoUpload(projectId, upload.uploadId);
    expect(cut).toMatchObject({
      id: upload.uploadId,
      projectId,
      revisionId,
      size: bytes.byteLength,
      mime: "video/mp4",
    });
    const db = await getDb();
    const [stored] = await db
      .select()
      .from(schema.videoCuts)
      .where(eq(schema.videoCuts.id, cut.id));
    expect(stored.storageKey).toMatch(/^cuts\//);
    expect(stored).not.toHaveProperty("data");
  });
});
