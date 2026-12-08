import { json, requireActor, route } from "@/server/http";
import { assertCanCreateProjects, newProjectOptions } from "@/server/projects";

/** Film folders and installed repos for the New project form, and where to install Studio's App. */
export const GET = route(async (request) => {
  const actor = await requireActor(request);
  assertCanCreateProjects(actor);
  const installation = Number(new URL(request.url).searchParams.get("installation"));
  return json(
    await newProjectOptions(actor, Number.isSafeInteger(installation) && installation > 0 ? installation : undefined),
  );
});
