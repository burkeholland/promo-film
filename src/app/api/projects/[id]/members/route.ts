import { z } from "zod";
import { json, requireActor, requireProjectAccess, route } from "@/server/http";
import { addProjectMember, listProjectMembers } from "@/server/projects";

const bodySchema = z.object({
  login: z.string().trim().min(1).max(40),
  role: z.enum(["viewer", "reviewer", "editor"]).default("reviewer"),
});

type Context = { params: Promise<{ id: string }> };

export const POST = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id } = await params;
  const { role } = await requireProjectAccess(id, actor, "edit");
  const body = bodySchema.parse(await request.json());
  const member = await addProjectMember(id, actor, role, body.login, body.role);
  return json({ member }, { status: member.added ? 201 : 200 });
});

export const GET = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id } = await params;
  const { role } = await requireProjectAccess(id, actor, "view");
  return json({ members: await listProjectMembers(id), role });
});
