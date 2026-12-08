import { z } from "zod";
import { env } from "@/server/env";
import { createPreviewCapability } from "@/server/preview-token";
import {
  HttpError,
  json,
  requireActor,
  requireRevision,
  requireWatchAccess,
  route,
} from "@/server/http";

const body = z.object({ revisionId: z.string() });
type Context = { params: Promise<{ id: string }> };

export const POST = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id } = await params;
  const { project, role } = await requireWatchAccess(id, actor);
  const input = body.parse(await request.json());
  // Link viewers only ever see the latest version.
  if (!role && input.revisionId !== project.activeRevisionId) {
    throw new HttpError(404, "Version not found");
  }
  const revision = await requireRevision(id, input.revisionId);
  const { capability, expiresAt } = createPreviewCapability({
    projectId: id,
    revisionId: revision.id,
    userId: actor.id,
  });
  return json({
    previewUrl: `${env().PROMO_PREVIEW_URL}/v/${encodeURIComponent(capability)}/`,
    revision: { id: revision.id, sha: revision.sha },
    expiresAt: new Date(expiresAt).toISOString(),
    expiresIn: Math.round((expiresAt - Date.now()) / 1000),
  });
});
