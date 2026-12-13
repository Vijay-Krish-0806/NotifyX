-- AlterTable
ALTER TABLE "deliveries" ADD COLUMN     "error_code" TEXT;

-- Hand-written from here on (Prisma cannot express a backfill or a CHECK).
--
-- Backfill: deliveries already in a failure status (from M4 step 4 sends) have their code only in
-- the reason of the event that moved them there, written as "<code>: <detail>". Without this,
-- the CHECK below would refuse to be added on any database that has such a row. A reason with no
-- ": " cannot be parsed and gets 'unknown' rather than a guess.
UPDATE "deliveries" AS d
SET "error_code" = COALESCE(NULLIF(split_part(latest."reason", ': ', 1), latest."reason"), 'unknown')
FROM (
  SELECT DISTINCT ON ("organization_id", "delivery_id")
         "organization_id", "delivery_id", "reason"
  FROM "delivery_events"
  WHERE "to_status" IN ('FAILED', 'RETRY_WAITING', 'DEAD_LETTER')
  ORDER BY "organization_id", "delivery_id", "created_at" DESC
) AS latest
WHERE d."organization_id" = latest."organization_id"
  AND d."id" = latest."delivery_id"
  AND d."status" IN ('FAILED', 'RETRY_WAITING', 'DEAD_LETTER');

-- A failure status without its code is refused, and so is a code on any other status. The
-- Delivery aggregate enforces the same rule; this makes it true for every writer, including a
-- hand edit, so a replayed API response can rely on the column.
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_error_code_check"
  CHECK (("status" IN ('FAILED', 'RETRY_WAITING', 'DEAD_LETTER')) = ("error_code" IS NOT NULL));
