import { z } from "zod";
import { json, requireActor, requireProjectAccess, route } from "@/server/http";
import { latestRender, startRender } from "@/server/renders";

const body = z.object({ revisionId: z.string().nullable().optional() });

type Context = { params: Promise<{ id: string }> };

export const GET = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id } = await params;
  await requireProjectAccess(id, actor, "view");
  return json({ render: await latestRender(id) });
});

export const POST = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id } = await params;
  const { project } = await requireProjectAccess(id, actor, "comment");
  const input = body.parse(await request.json().catch(() => ({})));
  return json({ render: await startRender(project, actor, input.revisionId) }, { status: 201 });
});
