import { and, asc, eq, gt, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import { id } from "@/server/ids";

interface EventInput {
  projectId: string;
  type: string;
  actorId: string | null;
  payload: Record<string, unknown>;
}

// Both the node-postgres and PGlite drivers, and their transactions, have this shape. Nested calls
// on a transaction become a savepoint, so the lock lasts until the outer transaction commits.
interface Executor {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  transaction(run: (tx: any) => Promise<void>): Promise<void>;
}

/**
 * Appends a project event. A per-project transaction lock is taken before the sequence value is
 * drawn, so for each project the order of `seq` is the order events commit. A watcher that reads
 * `seq > cursor` therefore never skips an event that commits late, or sees one twice.
 */
export async function appendEvent(executor: Executor, event: EventInput): Promise<void> {
  await executor.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`promo-event:${event.projectId}`}))`);
    await tx.insert(schema.events).values({ id: id("evt"), ...event });
  });
}

export async function recordEvent(event: EventInput): Promise<void> {
  await appendEvent((await getDb()) as Executor, event);
}

export function parseEventCursor(value: string | null | undefined): number {
  if (!value || !/^\d{1,15}$/.test(value)) return 0;
  return Number(value);
}

export async function listEvents(projectId: string, cursor: string | null) {
  const db = await getDb();
  const after = parseEventCursor(cursor);
  return db
    .select()
    .from(schema.events)
    .where(and(eq(schema.events.projectId, projectId), gt(schema.events.seq, after)))
    .orderBy(asc(schema.events.seq))
    .limit(100);
}

export async function latestEventCursor(projectId: string): Promise<string> {
  const db = await getDb();
  const [row] = await db
    .select({ seq: sql<string | number | null>`max(${schema.events.seq})` })
    .from(schema.events)
    .where(eq(schema.events.projectId, projectId));
  return String(row?.seq ?? 0);
}
