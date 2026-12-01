import { json, requireActor, requireProjectAccess, route } from "@/server/http";
import { createNote, listNotes, noteInputSchema } from "@/server/review";

type Context = { params: Promise<{ id: string }> };

export const GET = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id } = await params;
  await requireProjectAccess(id, actor, "view");
  const status = new URL(request.url).searchParams.get("status") ?? undefined;
  if (status && !["open", "claimed", "resolved"].includes(status)) {
    return json({ error: "Invalid note status" }, { status: 400 });
  }
  return json({ notes: await listNotes(id, status) });
});

export const POST = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id } = await params;
  await requireProjectAccess(id, actor, "comment");
  return json(
    { note: await createNote(id, actor, noteInputSchema.parse(await request.json())) },
    { status: 201 },
  );
});
