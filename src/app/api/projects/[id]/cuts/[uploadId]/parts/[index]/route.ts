import { HttpError, requireActor, requireProjectAccess, route, json } from "@/server/http";
import { putVideoChunk } from "@/server/videos";

type Context = { params: Promise<{ id: string; uploadId: string; index: string }> };

export const PUT = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id, uploadId, index } = await params;
  await requireProjectAccess(id, actor, "comment");
  if (!request.body) throw new HttpError(400, "Video chunk is required");
  const bytes = new Uint8Array(await request.arrayBuffer());
  const length = request.headers.get("content-length");
  if (length !== null && Number(length) !== bytes.byteLength) {
    throw new HttpError(400, `Received ${bytes.byteLength} bytes but Content-Length was ${length}`);
  }
  if (bytes.byteLength > 5 * 1024 * 1024 + 1) {
    throw new HttpError(413, "Video chunk is too large");
  }
  await putVideoChunk(id, uploadId, Number(index), bytes);
  return json({ ok: true });
});
