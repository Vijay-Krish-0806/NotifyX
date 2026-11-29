/**
 * Notification: one request from a customer's backend ("send order-shipped to Asha").
 *
 * It has no status of its own (plan Section 5.6). What happened to it is the sum of its
 * deliveries, one per channel. It also never changes after it is stored, so it is a plain
 * read-only record, not a class: there is no behaviour to protect.
 */
import type { JsonObject } from '../shared/json.js';
import type { EndUserId, NotificationId, OrganizationId } from '../shared/ids.js';

/**
 * The idempotency data sent with a request (M4). The key and the fingerprint (a hash of the
 * request body) always come as a pair: the key finds the earlier request, and the fingerprint
 * tells whether this retry has the same body. Grouping them in one optional object makes "a
 * key without a fingerprint" impossible to write, which two separate nullable fields would allow.
 */
export interface IdempotencyRecord {
  readonly key: string;
  readonly requestFingerprint: string;
}

export interface Notification {
  readonly id: NotificationId;
  readonly organizationId: OrganizationId;
  readonly endUserId: EndUserId;
  /** The event name the customer sent, e.g. 'order-shipped'. It selects the templates. */
  readonly event: string;
  /** The template variables, e.g. { name: 'Asha', orderId: '42' }. */
  readonly payload: JsonObject;
  /** Groups notifications for preferences (M8), e.g. 'marketing'; null means uncategorised. */
  readonly category: string | null;
  /** Critical notifications (password reset, security alerts) skip opt-outs in M8. */
  readonly critical: boolean;
  readonly idempotency: IdempotencyRecord | null;
  readonly scheduledAt: Date | null;
  readonly createdAt: Date;
}
