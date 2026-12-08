import { json, requireActor, route } from "@/server/http";
import { assertCanCreateProjects, folderSuggestions } from "@/server/projects";

/** Repo folders with film/edit.mjs that have no project yet, for the New project form. */
export const GET = route(async (request) => {
  const actor = await requireActor(request);
  assertCanCreateProjects(actor);
  return json({ suggestions: await folderSuggestions(actor) });
});
