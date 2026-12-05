import { HttpError, json, route } from "@/server/http";
import { authorizeRender } from "@/server/renders";
import { VIDEO_CHUNK_BYTES } from "@/server/video-storage";
import { putVideoChunk } from "@/server/videos";

type Context = { params: Promise<{ id: string; index: string }> };

/** One chunk of the rendered MP4. Left out of the proxy so large bodies aren't cut. */
export const PUT = route(async (request, { params }: Context) => {
  const { id, index } = await params;
  const render = await authorizeRender(id, request);
  if (render.state !== "running" || !render.uploadId) throw new HttpError(409, "Start the upload first");
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength > VIDEO_CHUNK_BYTES) throw new HttpError(413, "Video chunk is too large");
  await putVideoChunk(render.projectId, render.uploadId, Number(index), bytes);
  return json({ ok: true });
});
