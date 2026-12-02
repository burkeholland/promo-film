import { json, requireActor, route } from "@/server/http";
import { revokeToken } from "@/server/tokens";

type Context = { params: Promise<{ id: string }> };

export const DELETE = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id } = await params;
  await revokeToken(actor, id);
  return json({ ok: true });
});
