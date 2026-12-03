import { z } from "zod";
import { SITE_ROLES } from "@/server/db/schema";
import { json, requireAdmin, route } from "@/server/http";
import { setStudioRole } from "@/server/people";

const patchSchema = z.object({ role: z.enum(SITE_ROLES) });

type Context = { params: Promise<{ userId: string }> };

export const PATCH = route(async (request, { params }: Context) => {
  const admin = await requireAdmin(request);
  const { userId } = await params;
  const body = patchSchema.parse(await request.json());
  return json({ person: await setStudioRole(admin, userId, body.role) });
});
