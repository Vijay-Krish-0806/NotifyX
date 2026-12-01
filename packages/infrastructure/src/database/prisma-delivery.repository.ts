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
 * 2. Optimistic concurrency. Two workers can load the same delivery, both see PROCESSING, and
 *    both try to save a new status. The update below only matches a row whose status is still
 *    the one this copy loaded (`savedStatus`). The first save changes the status, so the second
 *    matches zero rows and fails instead of silently overwriting the first worker's result.
 *    "Optimistic" because nothing is locked while the work happens; the conflict is detected at
 *    save time, which is cheap when conflicts are rare.
 */
import {
  Delivery,
  DeliveryConcurrentUpdateError,
  type DeliveryEvent,
  type DeliveryId,
  type DeliveryRepository,
  type OrganizationId,
  toDeliveryId,
  toNotificationId,
  toOrganizationId,
  toTemplateVersionId,
} from '@notifyx/core';
import type { Delivery as DeliveryRow, Prisma } from '../generated/prisma/client.js';

export class PrismaDeliveryRepository implements DeliveryRepository {
  constructor(private readonly db: Prisma.TransactionClient) {}

  async save(delivery: Delivery): Promise<void> {
    const state = delivery.snapshot();
    const { savedStatus } = delivery;

    if (savedStatus === null) {
      await this.db.delivery.create({
        data: {
          id: state.id,
          organizationId: state.organizationId,
          notificationId: state.notificationId,
          channel: state.channel,
          status: state.status,
          templateVersionId: state.templateVersionId,
          provider: state.provider,
          scheduledAt: state.scheduledAt,
          createdAt: state.createdAt,
          updatedAt: state.updatedAt,
        },
      });
    } else {
      // updateMany, not update: `update` needs a unique key in its WHERE and throws when no row
      // matches; updateMany accepts the extra `status` condition and returns how many rows it
      // changed. In SQL: UPDATE deliveries SET ... WHERE organization_id = $1 AND id = $2 AND
      // status = $3. Under Postgres' default isolation (Read Committed), a concurrent update to
      // the same row makes this one wait, then re-check the WHERE against the committed row.
      const { count } = await this.db.delivery.updateMany({
        where: { organizationId: state.organizationId, id: state.id, status: savedStatus },
        // Only the columns that can change after creation. Rewriting the others would hide a
        // bug that changed one of them.
        data: { status: state.status, provider: state.provider, updatedAt: state.updatedAt },
      });
      // Zero rows: someone else changed the status first (or the row is gone). Throwing aborts
      // the Unit of Work, so none of this transaction's writes survive.
      if (count === 0) {
        throw new DeliveryConcurrentUpdateError(state.id, savedStatus);
      }
    }

    const events = delivery.unsavedEvents;
    if (events.length > 0) {
      await this.db.deliveryEvent.createMany({ data: events.map(toEventRow) });
    }

    // Last, after every write succeeded: if a write threw, the delivery still holds its unsaved
    // events, so nothing is lost from the in-memory copy either.
    delivery.markSaved();
  }

  async findById(organizationId: OrganizationId, id: DeliveryId): Promise<Delivery | undefined> {
    // By the (organization_id, id) pair: another tenant's delivery is never found (hard rule 4).
    const row = await this.db.delivery.findUnique({
      where: { organizationId_id: { organizationId, id } },
    });
    return row === null ? undefined : toDelivery(row);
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
  return Delivery.restore({
    id: toDeliveryId(row.id),
    organizationId: toOrganizationId(row.organizationId),
    notificationId: toNotificationId(row.notificationId),
    channel: row.channel,
    status: row.status,
    templateVersionId: toTemplateVersionId(row.templateVersionId),
    provider: row.provider,
    scheduledAt: row.scheduledAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}
