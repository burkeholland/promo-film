import { json, requireActor, requireProjectAccess, route } from "@/server/http";
import { createNote, isNoteStatus, listActivity, listNotes, noteInputSchema } from "@/server/review";

type Context = { params: Promise<{ id: string }> };

export const GET = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id } = await params;
  await requireProjectAccess(id, actor, "view");
  const status = new URL(request.url).searchParams.get("status") ?? undefined;
  if (status && !isNoteStatus(status)) {
    return json({ error: "Invalid note status" }, { status: 400 });
  }
  const notes = await listNotes(id, status);
  // The Studio asks for every thread at once; MCP clients read one with get_note.
  if (new URL(request.url).searchParams.get("activity") === "1") {
    return json({ notes, activity: await listActivity(id) });
  }
  return json({ notes });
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
