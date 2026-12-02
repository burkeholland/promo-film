import { json, requireActor, requireProjectAccess, route } from "@/server/http";
import { sendBackNote, sendBackInputSchema } from "@/server/review";

type Context = { params: Promise<{ id: string; noteId: string }> };

export const POST = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id, noteId } = await params;
  await requireProjectAccess(id, actor, "comment");
  return json({ note: await sendBackNote(id, noteId, actor, sendBackInputSchema.parse(await request.json())) });
});