-- Upgrade board_assets for tenant-scoped sha256 deduplication and add snapshot manifest + reference tables for mark-and-sweep GC
ALTER TABLE "board_assets" ADD COLUMN IF NOT EXISTS "tenant_id" integer REFERENCES "users"("id") ON DELETE CASCADE;
ALTER TABLE "board_assets" ADD COLUMN IF NOT EXISTS "storage_key" text;
ALTER TABLE "board_assets" ADD COLUMN IF NOT EXISTS "sha256" text;
ALTER TABLE "board_assets" ADD COLUMN IF NOT EXISTS "byte_size" integer DEFAULT 0 NOT NULL;
ALTER TABLE "board_assets" ADD COLUMN IF NOT EXISTS "deleted_at" timestamp;
ALTER TABLE "board_assets" ALTER COLUMN "board_id" DROP NOT NULL;

DROP INDEX IF EXISTS "board_assets_board_file_idx";

CREATE UNIQUE INDEX IF NOT EXISTS "board_assets_tenant_sha256_idx"
  ON "board_assets" ("tenant_id", "sha256");
CREATE INDEX IF NOT EXISTS "board_assets_deleted_at_idx"
  ON "board_assets" ("deleted_at");

CREATE TABLE IF NOT EXISTS "board_snapshots" (
  "id" serial PRIMARY KEY,
  "board_id" text NOT NULL REFERENCES "boards"("board_id") ON DELETE CASCADE,
  "version" integer NOT NULL,
  "storage_key" text NOT NULL,
  "asset_file_ids" jsonb NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "board_snapshots_board_version_idx"
  ON "board_snapshots" ("board_id", "version");

CREATE TABLE IF NOT EXISTS "board_asset_references" (
  "id" serial PRIMARY KEY,
  "asset_id" integer NOT NULL REFERENCES "board_assets"("id") ON DELETE CASCADE,
  "board_id" text NOT NULL REFERENCES "boards"("board_id") ON DELETE CASCADE,
  "file_id" text NOT NULL,
  "element_id" text NOT NULL,
  "snapshot_version" integer NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "board_asset_refs_board_file_el_ver_idx"
  ON "board_asset_references" ("board_id", "file_id", "element_id", "snapshot_version");
CREATE INDEX IF NOT EXISTS "board_asset_refs_asset_active_idx"
  ON "board_asset_references" ("asset_id", "is_active");
