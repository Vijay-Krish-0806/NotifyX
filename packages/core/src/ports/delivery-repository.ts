import type { Delivery } from '../delivery/delivery.js';
import type { DeliveryId, NotificationId, OrganizationId } from '../shared/ids.js';

/**
 * Port: stores and finds deliveries. The Prisma adapter comes in M2 step 7.
 *
 * There is no `updateStatus(id, status)` method on purpose. If there were, any caller could set
 * any status and skip both the state machine and the timeline. The only write is `save`, and
 * a Delivery can only have reached its status through `transitionTo`.
 */
export interface DeliveryRepository {
  /**
   * Writes the delivery and its unsaved events, then calls `delivery.markSaved(newVersion)`.
   *
   * - Never saved (`savedVersion` is null): inserts the row at version 1.
   * - Saved before: updates the row, and adds 1 to its version, only where the version still
   *   equals `savedVersion`. If no row matches, someone else saved it first: throws
   *   DeliveryConcurrentUpdateError and writes nothing.
   *
   * The row and the events must be written atomically, so call this inside UnitOfWork.run.
   */
  save(delivery: Delivery): Promise<void>;

  /** The delivery, or undefined if this organization has none with that ID. */
  findById(organizationId: OrganizationId, id: DeliveryId): Promise<Delivery | undefined>;

  /**
   * Every delivery of one notification, in channel order (email, sms, push, in_app: the order
   * SendNotification creates them in), so a rebuilt response lists them as the first one did.
   * Empty if this organization has no such notification.
   */
  findByNotification(
    organizationId: OrganizationId,
    notificationId: NotificationId,
  ): Promise<Delivery[]>;
}
