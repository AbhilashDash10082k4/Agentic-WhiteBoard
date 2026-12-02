-- Migration to ensure is_starred column exists on boards table
ALTER TABLE "boards" ADD COLUMN IF NOT EXISTS "is_starred" boolean DEFAULT false NOT NULL;
