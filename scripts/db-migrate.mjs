// Applies Drizzle migrations. Local/dev entry point (`pnpm db:migrate`).
// Uses the direct (unpooled) URL when provided, per Neon guidance.
import path from "node:path";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";

const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL (or DATABASE_URL_UNPOOLED) is required");
  process.exit(1);
}

const sql = postgres(url, { prepare: false, max: 1 });
try {
  await migrate(drizzle(sql), { migrationsFolder: path.join(process.cwd(), "drizzle") });
  console.log("migrations applied");
} finally {
  await sql.end();
}
