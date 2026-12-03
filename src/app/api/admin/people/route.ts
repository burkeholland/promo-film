import { z } from "zod";
import { SITE_ROLES } from "@/server/db/schema";
import { json, requireAdmin, route } from "@/server/http";
import { addStudioPerson, listStudioPeople } from "@/server/people";

const addSchema = z.object({
  login: z.string().trim().min(1).max(40),
  role: z.enum(SITE_ROLES),
});

export const GET = route(async (request) => {
  await requireAdmin(request);
  return json({ people: await listStudioPeople() });
});

export const POST = route(async (request) => {
  const admin = await requireAdmin(request);
  const body = addSchema.parse(await request.json());
  return json({ person: await addStudioPerson(admin, body.login, body.role) }, { status: 201 });
});
