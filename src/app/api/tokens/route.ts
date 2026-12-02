import { json, requireActor, route } from "@/server/http";
import { createToken, listTokens, tokenInputSchema } from "@/server/tokens";

export const GET = route(async (request) => {
  const actor = await requireActor(request);
  return json({ tokens: await listTokens(actor) });
});

export const POST = route(async (request) => {
  const actor = await requireActor(request);
  return json(
    { token: await createToken(actor, tokenInputSchema.parse(await request.json())) },
    { status: 201 },
  );
});
