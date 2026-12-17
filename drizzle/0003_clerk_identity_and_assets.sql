-- Add stable Clerk identity column & Drizzle-named unique constraint without truncating existing users
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "clerk_user_id" text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'users_clerk_user_id_unique'
  ) THEN
    ALTER TABLE "users" ADD CONSTRAINT "users_clerk_user_id_unique" UNIQUE ("clerk_user_id");
  END IF;
END $$;

UPDATE "boards" b
SET "user_id" = u."id"
FROM "users" u
WHERE b."user_id" IS NULL
  AND b."created_by" IS NOT NULL
  AND b."created_by" = u."email";

CREATE TABLE IF NOT EXISTS "board_assets" (
  "id" serial PRIMARY KEY,
  "board_id" text REFERENCES "boards"("board_id") ON DELETE CASCADE,
  "file_id" text NOT NULL,
  "mime_type" text NOT NULL,
  "data_url" text NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "board_assets_board_file_idx"
  ON "board_assets" ("board_id", "file_id");
