import { json, requireActor, requireProjectAccess, route } from "@/server/http";
import { postProgress, progressInputSchema } from "@/server/review";

type Context = { params: Promise<{ id: string; noteId: string }> };

export const POST = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id, noteId } = await params;
  await requireProjectAccess(id, actor, "comment");
  return json({ note: await postProgress(id, noteId, actor, progressInputSchema.parse(await request.json())) });
});