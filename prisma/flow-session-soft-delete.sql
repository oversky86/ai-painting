-- Soft delete support for FlowSession.
-- Run directly against Supabase PostgreSQL before deploying updated pet app code.
-- Idempotent: safe to re-run without overwriting existing "deleted" rows.

BEGIN;

ALTER TABLE "FlowSession"
  ADD COLUMN IF NOT EXISTS "status" TEXT,
  ADD COLUMN IF NOT EXISTS "deletedReason" TEXT;

UPDATE "FlowSession"
SET "status" = 'active'
WHERE "status" IS NULL OR "status" = '';

ALTER TABLE "FlowSession"
  ALTER COLUMN "status" SET DEFAULT 'active',
  ALTER COLUMN "status" SET NOT NULL;

DROP INDEX IF EXISTS "FlowSession_shop_visitorKey_key";

CREATE UNIQUE INDEX IF NOT EXISTS "FlowSession_shop_visitorKey_active_key"
  ON "FlowSession" ("shop", "visitorKey")
  WHERE "status" = 'active';

CREATE INDEX IF NOT EXISTS "FlowSession_shop_visitorKey_idx"
  ON "FlowSession" ("shop", "visitorKey");

CREATE INDEX IF NOT EXISTS "FlowSession_status_idx"
  ON "FlowSession" ("status");

COMMIT;
