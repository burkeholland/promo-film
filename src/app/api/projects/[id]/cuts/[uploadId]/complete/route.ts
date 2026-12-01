import { json, requireActor, requireProjectAccess, route } from "@/server/http";
import { completeVideoUpload } from "@/server/videos";

type Context = { params: Promise<{ id: string; uploadId: string }> };

export const POST = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id, uploadId } = await params;
  await requireProjectAccess(id, actor, "comment");
  return json({ cut: await completeVideoUpload(id, uploadId) }, { status: 201 });
});
