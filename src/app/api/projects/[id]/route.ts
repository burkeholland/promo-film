import { z } from "zod";
import { json, requireActor, requireProjectAccess, route } from "@/server/http";
import { deleteProject, getProjectSnapshot } from "@/server/projects";

type Context = { params: Promise<{ id: string }> };

const deleteSchema = z.object({ removeFolder: z.boolean().optional() });

export const GET = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id } = await params;
  const { role } = await requireProjectAccess(id, actor, "view");
  return json({ project: await getProjectSnapshot(id), role });
});

export const DELETE = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id } = await params;
  const text = await request.text();
  const body = deleteSchema.parse(text ? JSON.parse(text) : {});
  return json(await deleteProject(actor, id, body));
});
