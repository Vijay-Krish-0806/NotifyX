import type { DeliveryAttempt } from '../delivery/delivery-attempt.js';

/**
 * Port: records provider attempts. Insert-only: an attempt is history, and history that can be
 * edited is not evidence.
 *
 * Call it inside the same UnitOfWork.run as the delivery's status change, so "the delivery is
 * SENT" and "attempt 1 succeeded" are committed together or not at all.
 */
export interface DeliveryAttemptRepository {
  /**
   * Inserts the attempt. The unique key (organization_id, delivery_id, attempt_no) refuses a
   * second "attempt 1" for the same delivery, so a redelivered message (M5) cannot count twice.
   */
  add(attempt: DeliveryAttempt): Promise<void>;
}
