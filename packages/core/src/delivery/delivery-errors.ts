import { DomainError } from '../errors/domain-error.js';
import type { DeliveryId } from '../shared/ids.js';
import type { DeliveryStatus } from './delivery-status.js';

/**
 * Someone tried to move a delivery along an edge the lifecycle does not have, for example
 * SENT → QUEUED. This is always a bug or a stale read, never a normal outcome, so it is loud.
 *
 * `from` and `to` are kept as fields, not only in the message, so the code that catches it can
 * log them as structured data, and tests can check them without parsing text.
 */
export class InvalidDeliveryTransitionError extends DomainError {
  override readonly code = 'delivery.invalid_transition';

  constructor(
    readonly from: DeliveryStatus,
    readonly to: DeliveryStatus,
  ) {
    super(`A delivery cannot move from ${from} to ${to}`);
  }
}

/**
 * Saving a delivery found that its row changed since it was loaded: the database no longer has
 * the version this copy started from. Typical cause: two workers got the same message (Kafka
 * delivers at least once) and both tried QUEUED → PROCESSING. The first save wins; the second
 * gets this error instead of silently overwriting the first one's work.
 *
 * Whoever catches it should reload the delivery and decide again, usually "already handled,
 * skip". Retrying the same save would fail the same way.
 */
export class DeliveryConcurrentUpdateError extends DomainError {
  override readonly code = 'delivery.concurrent_update';

  constructor(
    readonly deliveryId: DeliveryId,
    readonly expectedVersion: number,
  ) {
    super(
      `Delivery ${deliveryId} is no longer at version ${String(expectedVersion)}; reload it and try again`,
    );
  }
}
