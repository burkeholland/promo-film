import { z } from "zod";
import { json, requireActor, requireProjectAccess, route } from "@/server/http";
import { beginVideoUpload } from "@/server/videos";

const body = z.object({
  revisionId: z.string().nullable().default(null),
  name: z.string().min(1).max(200),
  mime: z.string(),
  size: z.number().int().positive(),
});

type Context = { params: Promise<{ id: string }> };

export const POST = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id } = await params;
  await requireProjectAccess(id, actor, "comment");
  return json(await beginVideoUpload(id, actor, body.parse(await request.json())), {
    status: 201,
  });
});
