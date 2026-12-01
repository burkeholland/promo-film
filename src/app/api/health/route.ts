import { sql } from "drizzle-orm";
import { getDb } from "@/server/db";
import { json, route } from "@/server/http";

export const GET = route(async () => {
  const db = await getDb();
  await db.execute(sql`select 1`);
  return json({
    ok: true,
    db: true,
    version: process.env.APP_VERSION ?? "dev",
  });
});
