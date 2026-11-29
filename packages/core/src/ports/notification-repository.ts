import type { Notification } from '../notification/notification.js';
import type { NotificationId, OrganizationId } from '../shared/ids.js';

/**
 * Port: stores and finds notifications. The Prisma adapter comes in M2 step 7.
 *
 * Every lookup takes the organization ID as its own argument, and the adapter puts it in the
 * WHERE clause. That organization ID always comes from the authenticated context (hard rule 4).
 * Asking for another tenant's notification by its ID returns nothing, exactly as if it did not
 * exist: an attacker learns nothing by guessing IDs.
 */
export interface NotificationRepository {
  /** Inserts a new notification. Notifications are never updated. */
  add(notification: Notification): Promise<void>;

  /** The notification, or undefined if this organization has none with that ID. */
  findById(organizationId: OrganizationId, id: NotificationId): Promise<Notification | undefined>;
}
