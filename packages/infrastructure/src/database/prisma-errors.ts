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
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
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
