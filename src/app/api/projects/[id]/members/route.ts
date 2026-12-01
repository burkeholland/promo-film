import { z } from "zod";
import { json, requireActor, requireProjectAccess, route } from "@/server/http";
import { addProjectMember, listProjectMembers } from "@/server/projects";

const bodySchema = z.object({
  login: z.string().min(1).max(39),
  role: z.literal("reviewer").default("reviewer"),
});

type Context = { params: Promise<{ id: string }> };

export const POST = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id } = await params;
  await requireProjectAccess(id, actor, "full");
  const body = bodySchema.parse(await request.json());
  return json({ member: await addProjectMember(id, body.login, body.role) }, { status: 201 });
});

export const GET = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id } = await params;
  await requireProjectAccess(id, actor, "view");
  return json({ members: await listProjectMembers(id) });
});
