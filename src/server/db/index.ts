import path from "node:path";
import { mkdir } from "node:fs/promises";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { PGlite } from "@electric-sql/pglite";
import { env } from "@/server/env";
import { schema } from "./schema";

type PgDatabase = ReturnType<typeof drizzlePg<typeof schema>>;
type PgliteDatabase = ReturnType<typeof drizzlePglite<typeof schema>>;
export type Database = PgDatabase | PgliteDatabase;

const migrationsFolder = path.join(process.cwd(), "drizzle");
const MIGRATION_LOCK = 7_204_118_301;
const globalDb = globalThis as typeof globalThis & {
  __promoStudioDb?: Promise<Database>;
  __promoStudioDbClose?: () => Promise<void>;
};

async function createDatabase(): Promise<Database> {
  const config = env();
  if (config.DATABASE_URL) {
    const pool = new Pool({
      connectionString: config.DATABASE_URL,
      max: config.DATABASE_POOL_MAX,
      ssl:
        config.DATABASE_SSL === "1" || /sslmode=require/.test(config.DATABASE_URL)
          ? { rejectUnauthorized: false }
          : undefined,
    });
    pool.on("error", (error) => {
      console.warn("[db] idle client error:", error.message);
    });
    const db = drizzlePg(pool, { schema });
    try {
      // A session lock on one connection serializes migrations across replicas during rollouts.
      const lock = await pool.connect();
      try {
        await lock.query("select pg_advisory_lock($1)", [MIGRATION_LOCK]);
        try {
          // Migrate on the locked connection itself, so a pool of one cannot deadlock.
          await migratePg(drizzlePg(lock, { schema }), { migrationsFolder });
        } finally {
          await lock.query("select pg_advisory_unlock($1)", [MIGRATION_LOCK]);
        }
      } finally {
        lock.release();
      }
    } catch (error) {
      await pool.end().catch(() => undefined);
      throw error;
    }
    globalDb.__promoStudioDbClose = () => pool.end();
    return db;
  }

  if (config.NODE_ENV === "production") {
    throw new Error("DATABASE_URL is required in production");
  }
  const configured = config.PGLITE_DATA_DIR;
  const dataDir =
    configured === "memory://" ? configured : path.resolve(process.cwd(), configured);
  if (dataDir !== "memory://") await mkdir(dataDir, { recursive: true });
  const client = new PGlite(dataDir);
  await client.waitReady;
  const db = drizzlePglite(client, { schema });
  await migratePglite(db, { migrationsFolder });
  globalDb.__promoStudioDbClose = () => client.close();
  return db;
}

export function getDb(): Promise<Database> {
  if (!globalDb.__promoStudioDb) {
    const pending = createDatabase();
    globalDb.__promoStudioDb = pending;
    // A failed start (the database briefly unreachable, for example) must not stick: retry next call.
    pending.catch(() => {
      if (globalDb.__promoStudioDb === pending) delete globalDb.__promoStudioDb;
    });
  }
  return globalDb.__promoStudioDb;
}

export async function closeDb(): Promise<void> {
  await globalDb.__promoStudioDbClose?.();
  delete globalDb.__promoStudioDb;
  delete globalDb.__promoStudioDbClose;
}

export { schema };
