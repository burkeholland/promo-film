import { z } from "zod";
import {
  json,
  requireActor,
  requireProjectAccess,
  requireWatchAccess,
  route,
} from "@/server/http";
import {
  deleteProject,
  getProjectSnapshot,
  getWatchSnapshot,
  setLinkAccess,
} from "@/server/projects";

type Context = { params: Promise<{ id: string }> };

const deleteSchema = z.object({ removeFolder: z.boolean().optional() });
const patchSchema = z.object({ linkAccess: z.boolean() });

export const GET = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id } = await params;
  const { role } = await requireWatchAccess(id, actor);
  if (!role) return json({ project: await getWatchSnapshot(id), role });
  return json({ project: await getProjectSnapshot(id), role });
});

/** Editors and the owner turn "Anyone with the link" on and off. */
export const PATCH = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id } = await params;
  await requireProjectAccess(id, actor, "edit");
  const body = patchSchema.parse(await request.json());
  await setLinkAccess(id, body.linkAccess);
  return json({ linkAccess: body.linkAccess });
});

export const DELETE = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id } = await params;
  const text = await request.text();
  const body = deleteSchema.parse(text ? JSON.parse(text) : {});
  return json(await deleteProject(actor, id, body));
});
