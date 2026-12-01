/**
 * NotificationRepository (a core port) implemented with Prisma: the Repository pattern.
 *
 * Its whole job is translation. Core speaks in domain shapes (branded IDs, an `idempotency`
 * object that is either complete or absent); the table speaks in columns (two nullable text
 * columns). Keeping that translation here means core never sees a Prisma type, and a schema
 * change touches this file instead of every use case.
 *
 * It is built only by PrismaUnitOfWork, with that transaction's client (see that file for why).
 */
import {
  type JsonObject,
  type Notification,
  type NotificationId,
  type NotificationRepository,
  type OrganizationId,
  toEndUserId,
  toNotificationId,
  toOrganizationId,
} from '@notifyx/core';
import type { Notification as NotificationRow, Prisma } from '../generated/prisma/client.js';

export class PrismaNotificationRepository implements NotificationRepository {
  constructor(private readonly db: Prisma.TransactionClient) {}

  async add(notification: Notification): Promise<void> {
    await this.db.notification.create({
      data: {
        id: notification.id,
        organizationId: notification.organizationId,
        endUserId: notification.endUserId,
        event: notification.event,
        payload: notification.payload,
        category: notification.category,
        critical: notification.critical,
        idempotencyKey: notification.idempotency?.key ?? null,
        requestFingerprint: notification.idempotency?.requestFingerprint ?? null,
        scheduledAt: notification.scheduledAt,
        createdAt: notification.createdAt,
      },
    });
  }

  async findById(
    organizationId: OrganizationId,
    id: NotificationId,
  ): Promise<Notification | undefined> {
    // Looked up by the (organization_id, id) pair, never by id alone: a row of another tenant
    // does not match, so it comes back exactly like a row that does not exist (hard rule 4).
    const row = await this.db.notification.findUnique({
      where: { organizationId_id: { organizationId, id } },
    });
    return row === null ? undefined : toNotification(row);
  }
}

function toNotification(row: NotificationRow): Notification {
  return {
    id: toNotificationId(row.id),
    organizationId: toOrganizationId(row.organizationId),
    endUserId: toEndUserId(row.endUserId),
    event: row.event,
    payload: toPayload(row),
    category: row.category,
    critical: row.critical,
    // The migration's CHECK guarantees both columns are set or neither is, so testing both
    // here only satisfies the compiler; it never turns a half-set pair into null.
    idempotency:
      row.idempotencyKey !== null && row.requestFingerprint !== null
        ? { key: row.idempotencyKey, requestFingerprint: row.requestFingerprint }
        : null,
    scheduledAt: row.scheduledAt,
    createdAt: row.createdAt,
  };
}

/**
 * A jsonb column can hold any JSON value (an array, a number, null), but a payload is always an
 * object of template variables. A row that breaks that was written by something other than this
 * repository, and failing loudly here beats rendering a template with garbage later.
 */
function toPayload(row: NotificationRow): JsonObject {
  const { payload } = row;
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error(`Notification ${row.id} has a payload that is not a JSON object`);
  }
  // Prisma types object values as possibly undefined; JSON read from Postgres never contains
  // undefined, so the cast only narrows the type.
  return payload as JsonObject;
}
