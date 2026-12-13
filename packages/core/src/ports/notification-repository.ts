import type { Notification } from '../notification/notification.js';
import type { NotificationId, OrganizationId } from '../shared/ids.js';

export type NotificationAddResult = 'added' | 'idempotency_key_taken';

/**
 * Port: stores and finds notifications. The Prisma adapter comes in M2 step 7.
 *
 * Every lookup takes the organization ID as its own argument, and the adapter puts it in the
 * WHERE clause. That organization ID always comes from the authenticated context (hard rule 4).
 * Asking for another tenant's notification by its ID returns nothing, exactly as if it did not
 * exist: an attacker learns nothing by guessing IDs.
 */
export interface NotificationRepository {
  /**
   * Inserts a new notification. Notifications are never updated.
   *
   * 'idempotency_key_taken': the notification carries an idempotency key, and this organization
   * already has a notification with that key, so NOTHING was written. The database decides it
   * (unique (organization_id, idempotency_key)), so when two requests with the same key race,
   * exactly one gets 'added', even if both checked findByIdempotencyKey first and found nothing.
   * It does not throw for this case: in Postgres a failed statement aborts the whole
   * transaction, and the caller still needs that transaction to read the winner.
   */
  add(notification: Notification): Promise<NotificationAddResult>;

  /** The organization's notification sent with this Idempotency-Key, or undefined. */
  findByIdempotencyKey(
    organizationId: OrganizationId,
    key: string,
  ): Promise<Notification | undefined>;

  /** The notification, or undefined if this organization has none with that ID. */
  findById(organizationId: OrganizationId, id: NotificationId): Promise<Notification | undefined>;
}
