import { json, requireActor, requireProjectAccess, route } from "@/server/http";
import { getProjectSnapshot } from "@/server/projects";

type Context = { params: Promise<{ id: string }> };

export const GET = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id } = await params;
  const { role } = await requireProjectAccess(id, actor, "view");
  return json({ project: await getProjectSnapshot(id), role });
});
