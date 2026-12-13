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

/**
 * The Idempotency-Key was already used for a request with a DIFFERENT body. Refused, because
 * neither answer would be right: replaying the first notification ignores what the caller asked
 * for now, and sending the new one breaks the promise "one key, one notification". Nothing is
 * stored. The usual cause is a client that reuses one key for several sends; each send needs its
 * own key, and only a retry of the same send repeats it.
 */
export class IdempotencyKeyReusedError extends DomainError {
  override readonly code = 'idempotency.key_reused';

  constructor() {
    super('This Idempotency-Key was already used with a different request body');
  }
}
