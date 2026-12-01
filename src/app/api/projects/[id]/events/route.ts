import { json, requireActor, requireProjectAccess, route } from "@/server/http";
import { listEvents, parseEventCursor } from "@/server/events";

type Context = { params: Promise<{ id: string }> };

export const GET = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id } = await params;
  await requireProjectAccess(id, actor, "view");
  const search = new URL(request.url).searchParams;
  const wait = Math.min(25, Math.max(0, Number(search.get("wait")) || 0));
  const since = search.get("since");
  const deadline = Date.now() + wait * 1000;
  let events = await listEvents(id, since);
  while (events.length === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    events = await listEvents(id, since);
  }
  return json({
    events,
    cursor: String(events.at(-1)?.seq ?? parseEventCursor(since)),
  });
});
