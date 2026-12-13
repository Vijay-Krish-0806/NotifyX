/**
 * DeliveryRepository (a core port) implemented with Prisma.
 *
 * Two rules from core are completed here, in the database:
 *
 * 1. Every status change writes a delivery_events row (hard rule 5). The Delivery aggregate
 *    records an event for each transition; `save` writes the row and those events together.
 *    Because PrismaUnitOfWork is the only way to get this repository, both writes are always in
 *    one transaction: a crash between them rolls both back, never leaving a status with no event.
 *
 * 2. Optimistic concurrency. Two workers can load the same delivery, both at version 4, and
 *    both try to save a new status. The update below only matches a row whose version is still
 *    the one this copy loaded (`savedVersion`), and it moves the version to 5. So the second
 *    save matches zero rows and fails instead of silently overwriting the first worker's result.
 *    "Optimistic" because nothing is locked while the work happens; the conflict is detected at
 *    save time, which is cheap when conflicts are rare.
 *
 *    The guard is a version number, not the status, because statuses repeat: a copy loaded at
 *    PROCESSING (attempt 1) would still match after PROCESSING → RETRY_WAITING → PROCESSING
 *    (attempt 2) and overwrite the newer attempt. This is the ABA problem; a counter that only
 *    grows cannot come back to an old value, so it cannot be fooled. The integration test
 *    "rejects a stale copy even when the status has come back" reproduces it.
 */
import {
  Delivery,
  DeliveryConcurrentUpdateError,
  type DeliveryEvent,
  type DeliveryId,
  type DeliveryRepository,
  type NotificationId,
  type OrganizationId,
  toDeliveryId,
  toNotificationId,
  toOrganizationId,
  toTemplateVersionId,
} from '@notifyx/core';
import type { Delivery as DeliveryRow, Prisma } from '../generated/prisma/client.js';

/** The version a delivery row is inserted with. Every later save adds 1. */
const FIRST_VERSION = 1;

export class PrismaDeliveryRepository implements DeliveryRepository {
  constructor(private readonly db: Prisma.TransactionClient) {}

  async save(delivery: Delivery): Promise<void> {
    const state = delivery.snapshot();
    const { savedVersion } = delivery;
    const newVersion = savedVersion === null ? FIRST_VERSION : savedVersion + 1;

    if (savedVersion === null) {
      await this.db.delivery.create({
        data: {
          id: state.id,
          organizationId: state.organizationId,
          notificationId: state.notificationId,
          channel: state.channel,
          status: state.status,
          templateVersionId: state.templateVersionId,
          provider: state.provider,
          errorCode: state.errorCode,
          scheduledAt: state.scheduledAt,
          createdAt: state.createdAt,
          updatedAt: state.updatedAt,
          version: newVersion,
        },
      });
    } else {
      // updateMany, not update: `update` needs a unique key in its WHERE and throws when no row
      // matches; updateMany accepts the extra `version` condition and returns how many rows it
      // changed. In SQL: UPDATE deliveries SET ..., version = $4 WHERE organization_id = $1 AND
      // id = $2 AND version = $3. Under Postgres' default isolation (Read Committed), a
      // concurrent update to the same row makes this one wait, then re-check the WHERE against
      // the committed row, whose version has moved on.
      const { count } = await this.db.delivery.updateMany({
        where: { organizationId: state.organizationId, id: state.id, version: savedVersion },
        // Only the columns that can change after creation. Rewriting the others would hide a
        // bug that changed one of them.
        data: {
          status: state.status,
          provider: state.provider,
          errorCode: state.errorCode,
          updatedAt: state.updatedAt,
          version: newVersion,
        },
      });
      // Zero rows: someone else saved it first (or the row is gone). Throwing aborts the Unit of
      // Work, so none of this transaction's writes survive.
      if (count === 0) {
        throw new DeliveryConcurrentUpdateError(state.id, savedVersion);
      }
    }

    const events = delivery.unsavedEvents;
    if (events.length > 0) {
      await this.db.deliveryEvent.createMany({ data: events.map(toEventRow) });
    }

    // Last, after every write succeeded: if a write threw, the delivery still holds its unsaved
    // events, so nothing is lost from the in-memory copy either.
    delivery.markSaved(newVersion);
  }

  async findById(organizationId: OrganizationId, id: DeliveryId): Promise<Delivery | undefined> {
    // By the (organization_id, id) pair: another tenant's delivery is never found (hard rule 4).
    const row = await this.db.delivery.findUnique({
      where: { organizationId_id: { organizationId, id } },
    });
    return row === null ? undefined : toDelivery(row);
  }

  async findByNotification(
    organizationId: OrganizationId,
    notificationId: NotificationId,
  ): Promise<Delivery[]> {
    const rows = await this.db.delivery.findMany({
      // organization_id first: it is the tenant filter (hard rule 4) and leads the
      // (organization_id, notification_id, channel) unique index that serves this query.
      where: { organizationId, notificationId },
      // A Postgres enum sorts by its declared order (email, sms, push, in_app), not by name:
      // the order SendNotification creates them in.
      orderBy: { channel: 'asc' },
    });
    return rows.map(toDelivery);
  }
}

function toEventRow(event: DeliveryEvent): Prisma.DeliveryEventCreateManyInput {
  return {
    id: event.id,
    organizationId: event.organizationId,
    deliveryId: event.deliveryId,
    fromStatus: event.fromStatus,
    toStatus: event.toStatus,
    reason: event.reason,
    createdAt: event.createdAt,
  };
}

/**
 * Status and channel are passed straight across: core's values and the Postgres enum labels are
 * the same strings. If either side ever gains or renames a value, this assignment stops
 * compiling, which is exactly the warning we want.
 */
function toDelivery(row: DeliveryRow): Delivery {
  return Delivery.restore(
    {
      id: toDeliveryId(row.id),
      organizationId: toOrganizationId(row.organizationId),
      notificationId: toNotificationId(row.notificationId),
      channel: row.channel,
      status: row.status,
      templateVersionId: toTemplateVersionId(row.templateVersionId),
      provider: row.provider,
      errorCode: row.errorCode,
      scheduledAt: row.scheduledAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    },
    row.version,
  );
}
