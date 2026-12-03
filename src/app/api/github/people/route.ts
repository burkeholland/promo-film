import { json, requireActor, route } from "@/server/http";
import { searchGitHubPeople } from "@/server/github-users";

/** Type-ahead for the people picker: GitHub accounts matching a login or name. */
export const GET = route(async (request) => {
  const actor = await requireActor(request);
  const query = new URL(request.url).searchParams.get("q") ?? "";
  return json(
    { people: await searchGitHubPeople(actor, query) },
    { headers: { "Cache-Control": "private, max-age=60" } },
  );
});
