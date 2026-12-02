import { z } from "zod";
import { json, requireActor, requireProjectAccess, route } from "@/server/http";
import { heartbeat, listPresence } from "@/server/review";

const body = z.object({
  sessionId: z.string().min(1).max(100),
  revisionId: z.string(),
  cutTime: z.number().finite().nonnegative().max(86_400),
});

type Context = { params: Promise<{ id: string }> };

export const GET = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id } = await params;
  await requireProjectAccess(id, actor, "view");
  return json({ presence: await listPresence(id) });
});

export const POST = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id } = await params;
  await requireProjectAccess(id, actor, "view");
  return json({ presence: await heartbeat(id, actor, body.parse(await request.json())) });
});
