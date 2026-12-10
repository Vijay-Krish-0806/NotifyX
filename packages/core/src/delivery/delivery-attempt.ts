/**
 * DeliveryAttempt: one call to a provider for one delivery, and what came of it.
 *
 * Why separate from the delivery's status: a delivery is the GOAL ("get the order email to
 * Asha"), an attempt is one TRY. From M6 a delivery can take several tries (a timeout, then a
 * success), and its status only says where it is now. The attempts say how it got there, which
 * provider answered what, and how long each try took: the data for retry tuning, provider
 * health (circuit breakers, M6) and support questions.
 *
 * Only real provider calls are attempts. A delivery that failed before any provider was asked
 * (no phone number, no provider configured, a missing template variable) has no attempt: its
 * timeline event says why.
 *
 * A plain record, written once and never changed, like Notification.
 */
import type { DeliveryAttemptId, DeliveryId, OrganizationId } from '../shared/ids.js';

/** The values of the Postgres enum attempt_outcome. */
export type AttemptOutcome = 'succeeded' | 'failed';

export interface DeliveryAttempt {
  readonly id: DeliveryAttemptId;
  readonly organizationId: OrganizationId;
  readonly deliveryId: DeliveryId;
  /** NotificationProvider.name, e.g. 'smtp'. */
  readonly provider: string;
  /** 1, 2, 3, ... per delivery. Always 1 in M4 (no retries until M6). */
  readonly attemptNo: number;
  readonly outcome: AttemptOutcome;
  /** SendFailure.errorCode; null when it succeeded. */
  readonly errorCode: string | null;
  /** SendFailure.retryable; false when it succeeded (there is nothing to retry). */
  readonly retryable: boolean;
  /** How long the provider call took, in whole milliseconds. */
  readonly latencyMs: number;
  readonly createdAt: Date;
}
