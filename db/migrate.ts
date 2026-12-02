/**
 * File: migrate.ts
 * Description: Automated Drizzle migration runner that ensures prerequisite PostgreSQL schemas exist and executes migrations.
 * Connects to: db/schema.ts, drizzle.config.ts, package.json
 */

import { neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";
import { migrate } from "drizzle-orm/neon-http/migrator";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Function: runMigrations
 * Description: Connects to PostgreSQL via Neon driver, provisions auth schema, and executes Drizzle migrations.
 * Connects to: package.json db:migrate script
 */
export async function runMigrations(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("[db:migrate] Error: DATABASE_URL is not set.");
    process.exit(1);
  }

  const sql = neon(databaseUrl);
  const db = drizzle(sql);

  console.log("[db:migrate] Ensuring 'auth' schema exists in PostgreSQL...");
  await sql`CREATE SCHEMA IF NOT EXISTS "auth";`;

  const drizzleDir = path.resolve(process.cwd(), "drizzle");
  if (!fs.existsSync(drizzleDir)) {
    console.log("[db:migrate] No drizzle migrations directory found.");
    return;
  }

  console.log("[db:migrate] Applying Drizzle migrations from", drizzleDir);
  await migrate(db, { migrationsFolder: drizzleDir });
  console.log("[db:migrate] All migrations applied successfully.");
}

// Auto-run when executed directly via bun or node
if (
  process.argv[1] &&
  (process.argv[1].endsWith("migrate.ts") || process.argv[1].endsWith("migrate.js"))
) {
  runMigrations().catch((err) => {
    console.error("[db:migrate] Fatal migration error:", err);
    process.exit(1);
  });
}
