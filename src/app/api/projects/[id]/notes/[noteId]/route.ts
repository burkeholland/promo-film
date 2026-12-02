import { json, requireActor, requireProjectAccess, route } from "@/server/http";
import { getNote } from "@/server/review";

type Context = { params: Promise<{ id: string; noteId: string }> };

export const GET = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id, noteId } = await params;
  await requireProjectAccess(id, actor, "view");
  return json({ note: await getNote(id, noteId) });
});
