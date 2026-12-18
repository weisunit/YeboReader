// Runs migrations during the Vercel build, production only (docs §6).
// Preview/local builds skip it so they never touch the production database.
import path from "node:path";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";

if (process.env.VERCEL_ENV !== "production") {
  console.log(`skip migrate (VERCEL_ENV=${process.env.VERCEL_ENV ?? "unset"})`);
  process.exit(0);
}
const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!url) {
  console.error("VERCEL_ENV=production but DATABASE_URL is missing");
  process.exit(1);
}

const sql = postgres(url, { prepare: false, max: 1 });
try {
  await migrate(drizzle(sql), { migrationsFolder: path.join(process.cwd(), "drizzle") });
  console.log("migrations applied (production build)");
} finally {
  await sql.end();
}
