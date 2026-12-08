import { DomainError } from '../errors/domain-error.js';

/**
 * The end user cannot be deleted: notifications were sent to them, and those records point at
 * the end user's row.
 *
 * Why refuse instead of deleting the notifications too: notifications are the delivery history
 * (what was sent, when, whether it arrived). Silently erasing it because a customer removed a
 * user would destroy the record the dashboard and support rely on.
 *
 * The database is what detects this (a foreign key with ON DELETE RESTRICT), not a "does this
 * user have notifications?" query first: a notification created between that query and the
 * DELETE would slip through, and the constraint cannot be raced.
 */
export class EndUserHasNotificationsError extends DomainError {
  override readonly code = 'end_user.has_notifications';

  constructor() {
    // No externalId in the message: customers often use email addresses as IDs, and error
    // messages end up in logs.
    super('This end user has notifications and cannot be deleted');
  }
}
