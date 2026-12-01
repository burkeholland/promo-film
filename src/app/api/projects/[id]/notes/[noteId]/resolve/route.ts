import { z } from "zod";
import { json, requireActor, requireProjectAccess, route } from "@/server/http";
import { resolveNote } from "@/server/review";

type Context = { params: Promise<{ id: string; noteId: string }> };
const body = z.object({
  commit: z.string(),
  reply: z.string().trim().min(1).max(1000),
});

export const POST = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id, noteId } = await params;
  await requireProjectAccess(id, actor, "comment");
  return json({ note: await resolveNote(id, noteId, actor, body.parse(await request.json())) });
});
