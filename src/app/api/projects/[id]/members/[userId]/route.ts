import { json, requireActor, requireProjectAccess, route } from "@/server/http";
import { removeProjectMember } from "@/server/projects";

type Context = { params: Promise<{ id: string; userId: string }> };

export const DELETE = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id, userId } = await params;
  await requireProjectAccess(id, actor, "full");
  await removeProjectMember(id, userId);
  return json({ ok: true });
});
