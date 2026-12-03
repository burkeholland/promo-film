import { approveCliLogin, cliLoginSchema } from "@/server/cli-login";
import { json, requireActor, route } from "@/server/http";

export const POST = route(async (request) => {
  const actor = await requireActor(request);
  return json(await approveCliLogin(actor, cliLoginSchema.parse(await request.json())));
});
