/**
 * EndUserRepository (a core port) implemented with Prisma. Built only by PrismaUnitOfWork, so
 * every method runs inside the caller's transaction.
 *
 * Every query filters by organizationId: the pair (organization_id, external_id) is the end
 * user's identity. A query by external_id alone would find tenant B's user "42" for tenant A.
 */
import {
  type EmailAddress,
  type EndUser,
  EndUserHasNotificationsError,
  type EndUserRemoval,
  type EndUserRepository,
  type EndUserUpsert,
  type OrganizationId,
  toEndUserId,
  toOrganizationId,
} from '@notifyx/core';
import type { Prisma } from '../generated/prisma/client.js';
import { isForeignKeyViolationOf } from './prisma-errors.js';

type EndUserRow = Prisma.EndUserGetPayload<object>;

// The foreign key from notifications to end_users (init migration), ON DELETE RESTRICT.
const NOTIFICATIONS_END_USER_FOREIGN_KEY = 'notifications_organization_id_end_user_id_fkey';

/**
 * How many times upsert tries "insert, else update" before giving up. The second round exists
 * only for one race (see upsert); needing a third would take a concurrent delete AND a
 * concurrent re-insert inside the same few milliseconds, which is a bug or an attack, not traffic.
 */
const UPSERT_ATTEMPTS = 2;

export class PrismaEndUserRepository implements EndUserRepository {
  constructor(private readonly db: Prisma.TransactionClient) {}

  /**
   * Two statements, and the database settles every race between them:
   *
   * 1. INSERT ... ON CONFLICT DO NOTHING RETURNING *   (createManyAndReturn + skipDuplicates)
   *    Inserted a row -> 'created'. If another transaction is inserting the same
   *    (organization_id, external_id) at this moment, Postgres makes this statement WAIT for it
   *    to commit or roll back, then decides. So two parallel PUTs cannot both insert, and
   *    neither gets a unique-key error.
   * 2. Nothing inserted: the user exists, so UPDATE ... RETURNING * its contact fields
   *    -> 'updated'. At READ COMMITTED (Postgres's default) each statement sees everything
   *    committed before it started, so this sees the row step 1 collided with.
   *
   * The one gap: a concurrent DELETE commits between 1 and 2, so the update finds nothing. Then
   * the user no longer exists and inserting is right, so the loop goes round once more.
   *
   * Why not Prisma's upsert(): it cannot say whether it inserted or updated, and the API answers
   * 201 or 200 depending on that. Why not one INSERT ... ON CONFLICT DO UPDATE: it can only tell
   * the two apart by reading the Postgres-internal system column xmax, which is not a documented
   * contract.
   */
  async upsert(candidate: EndUser): Promise<EndUserUpsert> {
    for (let attempt = 1; attempt <= UPSERT_ATTEMPTS; attempt++) {
      const [inserted] = await this.db.endUser.createManyAndReturn({
        data: [
          {
            id: candidate.id,
            organizationId: candidate.organizationId,
            externalId: candidate.externalId,
            ...contactFields(candidate),
            createdAt: candidate.createdAt,
          },
        ],
        skipDuplicates: true,
      });
      if (inserted !== undefined) return { outcome: 'created', endUser: toEndUser(inserted) };

      const [updated] = await this.db.endUser.updateManyAndReturn({
        where: { organizationId: candidate.organizationId, externalId: candidate.externalId },
        data: contactFields(candidate),
      });
      if (updated !== undefined) return { outcome: 'updated', endUser: toEndUser(updated) };
    }
    throw new Error(
      `End user upsert did not settle after ${String(UPSERT_ATTEMPTS)} attempts: ` +
        'the row was deleted and re-created concurrently each time',
    );
  }

  async findByExternalId(
    organizationId: OrganizationId,
    externalId: string,
  ): Promise<EndUser | undefined> {
    // One lookup in the unique index (organization_id, external_id).
    const row = await this.db.endUser.findUnique({
      where: { organizationId_externalId: { organizationId, externalId } },
    });
    return row === null ? undefined : toEndUser(row);
  }

  async remove(organizationId: OrganizationId, externalId: string): Promise<EndUserRemoval> {
    try {
      // deleteMany, not delete: "no such user" is a normal answer here, and delete throws for it.
      const { count } = await this.db.endUser.deleteMany({ where: { organizationId, externalId } });
      return count === 1 ? 'deleted' : 'notFound';
    } catch (error) {
      if (isForeignKeyViolationOf(error, NOTIFICATIONS_END_USER_FOREIGN_KEY)) {
        throw new EndUserHasNotificationsError();
      }
      throw error;
    }
  }
}

/** The fields PUT replaces. Everything else (id, externalId, createdAt) never changes. */
function contactFields(endUser: EndUser) {
  return {
    email: endUser.email,
    phone: endUser.phone,
    locale: endUser.locale,
    timezone: endUser.timezone,
  };
}

function toEndUser(row: EndUserRow): EndUser {
  return {
    id: toEndUserId(row.id),
    organizationId: toOrganizationId(row.organizationId),
    externalId: row.externalId,
    // Only ever written from an EmailAddress (normalized), so the brand is restored, not assumed.
    email: row.email as EmailAddress | null,
    phone: row.phone,
    locale: row.locale,
    timezone: row.timezone,
    createdAt: row.createdAt,
  };
}
