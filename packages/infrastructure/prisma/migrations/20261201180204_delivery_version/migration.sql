-- AlterTable
ALTER TABLE "deliveries" ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- Hand-written (Prisma cannot express CHECK constraints): versions start at 1 and only grow, so
-- a value below 1 can only come from a bug or a hand edit. Rejecting it keeps that visible.
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_version_check" CHECK ("version" >= 1);
