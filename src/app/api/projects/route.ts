import { z } from "zod";
import { json, requireActor, route } from "@/server/http";
import { assertCanCreateProjects, createProject, visibleProjects } from "@/server/projects";

const createSchema = z.object({
  title: z.string(),
  kind: z.enum(["live", "upload"]).default("live"),
  repoOwner: z.string().nullable().optional(),
  repoName: z.string().nullable().optional(),
  repoBranch: z.string().nullable().optional(),
  repoPath: z.string().nullable().optional(),
});

export const GET = route(async (request) => {
  const actor = await requireActor(request);
  return json({ projects: await visibleProjects(actor) });
});

export const POST = route(async (request) => {
  const actor = await requireActor(request);
  assertCanCreateProjects(actor);
  const body = createSchema.parse(await request.json());
  return json({ project: await createProject(actor, body) }, { status: 201 });
});
