import { DomainError } from '../errors/domain-error.js';

/** The `to` of a send names no end user of this organization (create it with PUT first). */
export class UnknownRecipientError extends DomainError {
  override readonly code = 'notification.unknown_recipient';

  constructor() {
    // No externalId in the message: customers often use email addresses as IDs.
    super('No end user with this externalId exists');
  }
}

/**
 * The event has no template on any requested channel, so there is nothing to send. Refused
 * rather than stored as a notification with no deliveries: a silent no-op would hide a typo in
 * the event name ("order-shiped") from the customer.
 */
export class NoTemplatesForEventError extends DomainError {
  override readonly code = 'notification.no_templates';

  constructor() {
    super('The event has no template on the requested channels');
  }
}
