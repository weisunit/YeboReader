import { neon } from "@neondatabase/serverless";
import { drizzle as drizzleNeon } from "drizzle-orm/neon-http";
import { drizzle as drizzlePostgres, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import { getDbConfig } from "@/lib/server/env";
import * as schema from "@/drizzle/schema";

/**
 * Database driver is picked per deployment track (docs D16):
 * - Vercel/Neon: neon-http (stateless HTTP, made for serverless)
 * - Docker/local: postgres-js over TCP
 * The difference is confined to this module; app code uses Drizzle only.
 */

type Db = PostgresJsDatabase<typeof schema> | ReturnType<typeof drizzleNeon>;

const globalStore = globalThis as unknown as {
  readersDb?: Db;
  readersSql?: postgres.Sql;
};

export function getDb(): Db {
  if (globalStore.readersDb) return globalStore.readersDb;
  const { url, driver } = getDbConfig();
  let db: Db;
  if (driver === "neon") {
    const client = neon(url);
    db = drizzleNeon(client, { schema });
  } else {
    // prepare:false keeps it safe behind pooled endpoints (PgBouncer transaction mode)
    const sql = postgres(url, { prepare: false });
    globalStore.readersSql = sql;
    db = drizzlePostgres(sql, { schema });
  }
  globalStore.readersDb = db;
  return db;
}
