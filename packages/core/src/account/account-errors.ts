import { DomainError } from '../errors/domain-error.js';

/**
 * Sign-up used an email that already belongs to a member. Emails are unique across ALL
 * tenants, because login starts from the email alone, before any tenant is known.
 *
 * The database's unique constraint is what detects it, not a "does it exist?" query first:
 * two sign-ups racing with the same email would both pass such a check, and only the
 * constraint stops the second one. The repository translates the database error into this.
 */
export class EmailAlreadyRegisteredError extends DomainError {
  override readonly code = 'account.email_already_registered';

  constructor() {
    // No email in the message: error messages end up in logs, and an email is personal data.
    super('A member with this email already exists');
  }
}
