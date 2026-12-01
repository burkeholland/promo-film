import { HttpError, json, requireActor, requireProjectAccess, route } from "@/server/http";
import { listProjectAssets, uploadProjectAsset } from "@/server/assets";

type Context = { params: Promise<{ id: string }> };

export const GET = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id } = await params;
  await requireProjectAccess(id, actor, "view");
  return json({ assets: await listProjectAssets(id) });
});

// Recordings and sounds that are not in Git (ignored, or too large) are uploaded here and served
// by the preview at the same path, e.g. PUT ?path=assets/video/recording.mp4 with the raw bytes.
export const PUT = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id } = await params;
  await requireProjectAccess(id, actor, "comment");
  const assetPath = new URL(request.url).searchParams.get("path");
  if (!assetPath) throw new HttpError(400, "path is required");
  if (!request.body) throw new HttpError(400, "The asset body is empty");
  const length = request.headers.get("content-length");
  const expected = length === null ? undefined : Number(length);
  if (expected !== undefined && (!Number.isSafeInteger(expected) || expected < 0)) {
    throw new HttpError(400, "Content-Length is invalid");
  }
  return json(
    { asset: await uploadProjectAsset(id, actor, assetPath, request.body, expected) },
    { status: 201 },
  );
});
