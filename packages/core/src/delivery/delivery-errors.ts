import { DomainError } from '../errors/domain-error.js';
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
