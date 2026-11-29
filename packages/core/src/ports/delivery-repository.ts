import type { Delivery } from '../delivery/delivery.js';
import type { DeliveryId, OrganizationId } from '../shared/ids.js';

/**
 * Port: stores and finds deliveries. The Prisma adapter comes in M2 step 7.
 *
 * There is no `updateStatus(id, status)` method on purpose. If there were, any caller could set
 * any status and skip both the state machine and the timeline. The only write is `save`, and
 * a Delivery can only have reached its status through `transitionTo`.
 */
export interface DeliveryRepository {
  /**
   * Writes the delivery and its unsaved events, then calls `delivery.markSaved()`.
   *
   * - Never saved (`savedStatus` is null): inserts the row.
   * - Saved before: updates the row only where its status still equals `savedStatus`. If no row
   *   matches, someone else changed it first: throws DeliveryConcurrentUpdateError and writes
   *   nothing.
   *
   * The row and the events must be written atomically, so call this inside UnitOfWork.run.
   */
  save(delivery: Delivery): Promise<void>;

  /** The delivery, or undefined if this organization has none with that ID. */
  findById(organizationId: OrganizationId, id: DeliveryId): Promise<Delivery | undefined>;
}
