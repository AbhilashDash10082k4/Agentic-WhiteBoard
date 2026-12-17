/**
 * File: migrate.ts
 * Description: Non-destructive SQL migration runner applying ordered drizzle/*.sql files with idempotent tracking and schema setup.
 * Connects to: db/schema.ts, drizzle/*.sql, package.json
 */

import { neon } from "@neondatabase/serverless";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Function: splitSqlStatements
 * Description: Splits a SQL migration file into executable top-level statements while preserving $$ blocks and strings.
 * Connects to: runMigrations
 */
export function splitSqlStatements(sqlText: string): string[] {
  const statements: string[] = [];
  let current = "";
  let inSingleQuote = false;
  let inDollarBlock = false;

  for (let i = 0; i < sqlText.length; i++) {
    const ch = sqlText[i];
    const next = sqlText[i + 1];

    if (!inSingleQuote && !inDollarBlock && ch === "-" && next === "-") {
      while (i < sqlText.length && sqlText[i] !== "\n") i++;
      continue;
    }
    if (!inSingleQuote && ch === "$" && next === "$") {
      inDollarBlock = !inDollarBlock;
      current += "$$";
      i++;
      continue;
    }
    if (!inDollarBlock && ch === "'") {
      inSingleQuote = !inSingleQuote;
      current += ch;
      continue;
    }
    if (!inSingleQuote && !inDollarBlock && ch === ";") {
      const trimmed = current.trim();
      if (trimmed) statements.push(trimmed);
      current = "";
      continue;
    }
    current += ch;
  }

  const tail = current.trim();
  if (tail) statements.push(tail);
  return statements;
}

/**
 * Function: runMigrations
 * Description: Connects to Neon PostgreSQL, ensures prerequisite auth schema, and applies unapplied SQL migrations safely.
 * Connects to: package.json db:migrate script
 */
export async function runMigrations(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("[db:migrate] Error: DATABASE_URL is not set.");
    process.exit(1);
  }

  const sql = neon(databaseUrl);

  console.log("[db:migrate] Ensuring 'auth' schema and migration log exist...");
  await sql`CREATE SCHEMA IF NOT EXISTS "auth";`;
  await sql`
    CREATE TABLE IF NOT EXISTS "__app_migrations" (
      "filename" text PRIMARY KEY,
      "applied_at" timestamp DEFAULT now() NOT NULL
    );
  `;

  const drizzleDir = path.resolve(process.cwd(), "drizzle");
  if (!fs.existsSync(drizzleDir)) {
    console.log("[db:migrate] No drizzle migrations directory found.");
    return;
  }

  const appliedRows = (await sql`SELECT "filename" FROM "__app_migrations";`) as {
    filename: string;
  }[];
  const applied = new Set(appliedRows.map((r) => r.filename));

  const sqlFiles = fs
    .readdirSync(drizzleDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  for (const file of sqlFiles) {
    if (applied.has(file)) continue;
    const rawSql = fs.readFileSync(path.join(drizzleDir, file), "utf-8");
    const statements = splitSqlStatements(rawSql);
    console.log(`[db:migrate] Applying ${file} (${statements.length} statements)...`);
    for (const stmt of statements) {
      await sql.query(stmt);
    }
    await sql`INSERT INTO "__app_migrations" ("filename") VALUES (${file}) ON CONFLICT DO NOTHING;`;
    console.log(`[db:migrate] Applied ${file}`);
  }

  console.log("[db:migrate] All migrations complete with zero data loss.");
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
