import { json, requireActor, requireProjectAccess, route } from "@/server/http";
import { captionInputSchema, createCaptionEdit, listCaptionEdits } from "@/server/review";

type Context = { params: Promise<{ id: string }> };

export const GET = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id } = await params;
  await requireProjectAccess(id, actor, "view");
  return json({ edits: await listCaptionEdits(id) });
});

export const POST = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id } = await params;
  await requireProjectAccess(id, actor, "comment");
  return json(
    { edit: await createCaptionEdit(id, actor, captionInputSchema.parse(await request.json())) },
    { status: 201 },
  );
});
