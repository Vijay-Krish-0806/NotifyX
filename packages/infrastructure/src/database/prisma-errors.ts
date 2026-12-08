/**
 * Recognizes database errors that a repository must translate into domain errors.
 *
 * Why check the constraint NAME and not just "a unique violation happened": a table can have
 * several unique keys (members has its primary key and its email). Reporting a duplicate
 * primary key as "email already registered" would send the user hunting for a problem they
 * do not have, and hide a real bug.
 *
 * The error's shape was probed against Prisma 7.10.1 with @prisma/adapter-pg (2026-12-03):
 *   code: 'P2002'
 *   meta.driverAdapterError.cause: { kind: 'UniqueConstraintViolation', originalCode: '23505',
 *                                    constraint: { index: 'members_email_key' }, table: ... }
 * The fields are read defensively (`unknown`, narrowed step by step) because they are not part
 * of Prisma's typed API and could change in a later version; the tests would then fail.
 */
import { Prisma } from '../generated/prisma/client.js';

export function isUniqueViolationOf(error: unknown, constraintName: string): boolean {
  return isPrismaErrorOn(error, 'P2002', constraintName);
}

/**
 * A row could not be deleted (or changed) because a foreign key still points at it.
 *
 * Probed against Prisma 7.10.1 with @prisma/adapter-pg (2026-12-07), deleting an end user that a
 * notification references:
 *   code: 'P2003'
 *   meta.driverAdapterError.cause: { kind: 'RestrictViolation', originalCode: '23001',
 *     constraint: { index: 'notifications_organization_id_end_user_id_fkey' } }
 * Note 23001 (restrict_violation), not the more familiar 23503 (foreign_key_violation): Postgres
 * uses 23001 when the key says ON DELETE RESTRICT. Matching on Prisma's code plus the constraint
 * name covers both.
 */
export function isForeignKeyViolationOf(error: unknown, constraintName: string): boolean {
  return isPrismaErrorOn(error, 'P2003', constraintName);
}

function isPrismaErrorOn(error: unknown, prismaCode: string, constraintName: string): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== prismaCode) {
    return false;
  }
  const cause = property(property(error.meta, 'driverAdapterError'), 'cause');
  const constraint = property(cause, 'constraint');
  return property(constraint, 'index') === constraintName;
}

function property(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null && key in value
    ? (value as Record<string, unknown>)[key]
    : undefined;
}
