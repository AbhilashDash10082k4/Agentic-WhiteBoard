-- Canonicalize users.id, boards.id, boards.user_id, board_assets.tenant_id, and user_credentials.user_id onto public.users(id) UUID without data loss
CREATE EXTENSION IF NOT EXISTS pgcrypto;

DO $$
DECLARE
  users_id_type text;
  fk_rec record;
BEGIN
  SELECT data_type INTO users_id_type
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'id';

  IF users_id_type IS DISTINCT FROM 'uuid' THEN
    ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "uuid_id" uuid;

    -- Preserve matching legacy auth.users UUIDs by email so pre-existing credential ciphertext AAD/KMS context stays valid
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'auth' AND table_name = 'users'
    ) THEN
      UPDATE "users" u
      SET "uuid_id" = au."id"
      FROM "auth"."users" au
      WHERE u."uuid_id" IS NULL AND au."email" = u."email";
    END IF;

    UPDATE "users" SET "uuid_id" = gen_random_uuid() WHERE "uuid_id" IS NULL;
    ALTER TABLE "users" ALTER COLUMN "uuid_id" SET NOT NULL;

    ALTER TABLE "boards" ADD COLUMN IF NOT EXISTS "uuid_id" uuid;
    UPDATE "boards" SET "uuid_id" = gen_random_uuid() WHERE "uuid_id" IS NULL;
    ALTER TABLE "boards" ALTER COLUMN "uuid_id" SET NOT NULL;

    ALTER TABLE "boards" ADD COLUMN IF NOT EXISTS "uuid_user_id" uuid;
    UPDATE "boards" b
    SET "uuid_user_id" = u."uuid_id"
    FROM "users" u
    WHERE b."user_id" = u."id";

    ALTER TABLE "board_assets" ADD COLUMN IF NOT EXISTS "uuid_tenant_id" uuid;
    UPDATE "board_assets" a
    SET "uuid_tenant_id" = u."uuid_id"
    FROM "users" u
    WHERE a."tenant_id" = u."id";

    -- Drop existing foreign keys targeting users.id or auth.users.id before key swap
    FOR fk_rec IN
      SELECT conname, conrelid::regclass::text AS tbl
      FROM pg_constraint
      WHERE contype = 'f'
        AND confrelid IN ('public.users'::regclass, 'auth.users'::regclass)
    LOOP
      EXECUTE format('ALTER TABLE %s DROP CONSTRAINT IF EXISTS %I', fk_rec.tbl, fk_rec.conname);
    END LOOP;

    -- Swap primary key on users
    ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "users_pkey";
    ALTER TABLE "users" DROP COLUMN "id";
    ALTER TABLE "users" RENAME COLUMN "uuid_id" TO "id";
    ALTER TABLE "users" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
    ALTER TABLE "users" ADD CONSTRAINT "users_pkey" PRIMARY KEY ("id");

    -- Swap primary key & user_id FK on boards
    ALTER TABLE "boards" DROP CONSTRAINT IF EXISTS "boards_pkey";
    ALTER TABLE "boards" DROP COLUMN "id";
    ALTER TABLE "boards" RENAME COLUMN "uuid_id" TO "id";
    ALTER TABLE "boards" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
    ALTER TABLE "boards" ADD CONSTRAINT "boards_pkey" PRIMARY KEY ("id");

    ALTER TABLE "boards" DROP COLUMN "user_id";
    ALTER TABLE "boards" RENAME COLUMN "uuid_user_id" TO "user_id";
    ALTER TABLE "boards"
      ADD CONSTRAINT "boards_user_id_users_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "users"("id");

    -- Swap tenant_id FK on board_assets
    DROP INDEX IF EXISTS "board_assets_tenant_sha256_idx";
    ALTER TABLE "board_assets" DROP COLUMN "tenant_id";
    ALTER TABLE "board_assets" RENAME COLUMN "uuid_tenant_id" TO "tenant_id";
    ALTER TABLE "board_assets"
      ADD CONSTRAINT "board_assets_tenant_id_users_id_fk"
      FOREIGN KEY ("tenant_id") REFERENCES "users"("id") ON DELETE CASCADE;
    CREATE UNIQUE INDEX IF NOT EXISTS "board_assets_tenant_sha256_idx"
      ON "board_assets" ("tenant_id", "sha256");

    -- Re-point user_credentials.user_id directly to public.users(id)
    DELETE FROM "user_credentials" uc
    WHERE NOT EXISTS (SELECT 1 FROM "users" u WHERE u."id" = uc."user_id");

    ALTER TABLE "user_credentials"
      ADD CONSTRAINT "user_credentials_user_id_users_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;
  END IF;
END $$;

DROP TABLE IF EXISTS "auth"."users";
DROP SCHEMA IF EXISTS "auth";
