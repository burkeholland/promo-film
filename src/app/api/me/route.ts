import { json, requireActor, route } from "@/server/http";

export const GET = route(async (request) => {
  const actor = await requireActor(request);
  return json({ user: actor });
});
