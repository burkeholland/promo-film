import { json, requireActor, requireProjectAccess, route } from "@/server/http";
import { refreshProjectRevision } from "@/server/projects";

type Context = { params: Promise<{ id: string }> };

export const POST = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id } = await params;
  const { project } = await requireProjectAccess(id, actor, "comment");
  return json(await refreshProjectRevision(actor, project));
});
