-- Hot-table rollout for the AI pause columns added in ai_pause_schema. Both
-- partial indexes are built CONCURRENTLY so conversation writes are not blocked
-- for the duration of the build, and the FK added NOT VALID is validated here:
-- validation scans existing rows without taking a lock that blocks writes.
--
-- CREATE INDEX CONCURRENTLY cannot run in a transaction, so this file runs
-- unwrapped and every statement is re-runnable. A failed CONCURRENTLY build
-- leaves an INVALID index that IF NOT EXISTS would skip, so it is dropped first.
-- That plain DROP INDEX needs an ACCESS EXCLUSIVE lock, so only it runs under
-- lock_timeout. The CONCURRENTLY build takes no lock that blocks writers and
-- only waits for older transactions, so it runs without a timeout.
SET lock_timeout = '5s';--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"Conversation_aiPausedUntil_idx"') AND NOT indisvalid) THEN
    DROP INDEX "Conversation_aiPausedUntil_idx";
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"Conversation_aiPausedByUserId_idx"') AND NOT indisvalid) THEN
    DROP INDEX "Conversation_aiPausedByUserId_idx";
  END IF;
END $$;--> statement-breakpoint
RESET lock_timeout;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Conversation_aiPausedUntil_idx" ON "Conversation" ("aiPausedUntil") WHERE "aiPausedUntil" IS NOT NULL;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Conversation_aiPausedByUserId_idx" ON "Conversation" ("aiPausedByUserId") WHERE "aiPausedByUserId" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "Conversation" VALIDATE CONSTRAINT "Conversation_aiPausedByUserId_User_id_fkey";
