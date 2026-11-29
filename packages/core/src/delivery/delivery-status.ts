/**
 * The delivery lifecycle (plan Section 5.6) as a finite state machine.
 *
 * A delivery is one channel of one notification ("the email for order 42"). Its status is what
 * the dashboard shows, what retries act on and what analytics count, so a status that skips a
 * step (PENDING straight to DELIVERED) would make all three lie. The rule is therefore kept as
 * data in one table, and one function checks every move against it.
 */
import { InvalidDeliveryTransitionError } from './delivery-errors.js';

/**
 * A plain object plus a union type instead of a TypeScript `enum`: the values are ordinary
 * strings, the same ones the Postgres enum stores (M2 step 4), and nothing extra is generated
 * at runtime. Use it as a value (`DeliveryStatus.SENT`) or as a type (`status: DeliveryStatus`).
 */
export const DeliveryStatus = {
  /** Waiting for its `scheduled_at` time (M8). */
  SCHEDULED: 'SCHEDULED',
  /** Created and ready to be routed. */
  PENDING: 'PENDING',
  /** Handed to the channel's queue (Kafka from M5). */
  QUEUED: 'QUEUED',
  /** A worker is sending it now. */
  PROCESSING: 'PROCESSING',
  /** The last attempt failed with a retryable error; it waits for its backoff to expire. */
  RETRY_WAITING: 'RETRY_WAITING',
  /** The provider accepted it. Not yet proof that it reached the person. */
  SENT: 'SENT',
  /** The provider confirmed it reached the recipient. Final. */
  DELIVERED: 'DELIVERED',
  /** Will never be retried: a non-retryable error, or the provider reported a bounce. Final. */
  FAILED: 'FAILED',
  /** Retries ran out (or the message is poison). Final unless someone replays it by hand. */
  DEAD_LETTER: 'DEAD_LETTER',
  /** Not sent on purpose, for example the recipient opted out (M8). Final. */
  SUPPRESSED: 'SUPPRESSED',
  /** Stopped before sending, for example a scheduled notification was canceled. Final. */
  CANCELED: 'CANCELED',
} as const;

export type DeliveryStatus = (typeof DeliveryStatus)[keyof typeof DeliveryStatus];

/**
 * Each status → the statuses it may move to next. An empty list means the status is final.
 *
 * `Record<DeliveryStatus, ...>` makes the compiler demand an entry for every status: add a new
 * status to the object above and forget it here, and the project no longer compiles. That is
 * the difference between a table and a scattered set of `if` checks.
 */
const ALLOWED_TRANSITIONS: Readonly<Record<DeliveryStatus, readonly DeliveryStatus[]>> = {
  SCHEDULED: ['PENDING', 'CANCELED'],
  // PROCESSING here is a shortcut for M4's synchronous MVP, where the API sends the message
  // itself without a queue. M5 puts Kafka in between and removes it, so every send goes
  // through QUEUED.
  PENDING: ['QUEUED', 'SUPPRESSED', 'CANCELED', 'PROCESSING'],
  QUEUED: ['PROCESSING'],
  PROCESSING: ['SENT', 'RETRY_WAITING', 'FAILED', 'DEAD_LETTER'],
  RETRY_WAITING: ['PROCESSING'],
  // SENT → FAILED: the provider accepted the message, then reported a bounce.
  SENT: ['DELIVERED', 'FAILED'],
  // The one way out of a dead letter is a person deciding to replay it.
  DEAD_LETTER: ['QUEUED'],
  DELIVERED: [],
  FAILED: [],
  SUPPRESSED: [],
  CANCELED: [],
};

/**
 * The single gate every status change passes through. It returns nothing on success and throws
 * on an edge the lifecycle does not have, so a caller cannot ignore the answer the way it could
 * ignore a `false`.
 *
 * Moving to the same status (PROCESSING → PROCESSING) is rejected too: it is not in the table.
 * When a duplicate message arrives (at-least-once, M5), the consumer must notice and skip it,
 * not quietly rewrite the status.
 */
export function assertTransition(from: DeliveryStatus, to: DeliveryStatus): void {
  if (!ALLOWED_TRANSITIONS[from].includes(to)) {
    throw new InvalidDeliveryTransitionError(from, to);
  }
}
