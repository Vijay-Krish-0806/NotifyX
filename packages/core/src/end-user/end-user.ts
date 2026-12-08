/**
 * EndUser: a person in the customer's product ("user 42 at Acme") whom NotifyX notifies.
 *
 * Not to be confused with a Member, who works for the customer and uses our dashboard. End
 * users never log in to NotifyX; the customer's backend tells us about them.
 *
 * Identity: the customer knows the person by `externalId` (their own ID), unique within one
 * organization. Two tenants may each have a user "42", which are different people. `id` is our
 * own key, used by foreign keys (notifications point at it) and never shown on the public API.
 *
 * Contact fields are `null` when unknown, and null is meaningful: PUT replaces the whole end user,
 * so "no phone" must be a value that can be stored, not a missing property.
 */
import type { EmailAddress } from '../account/email-address.js';
import type { EndUserId, OrganizationId } from '../shared/ids.js';

export interface EndUser {
  readonly id: EndUserId;
  readonly organizationId: OrganizationId;
  readonly externalId: string;
  /** Normalized (trimmed, lowercased), like members' emails. */
  readonly email: EmailAddress | null;
  /** E.164, e.g. "+919876543210". */
  readonly phone: string | null;
  /** BCP 47, canonical form, e.g. "en-IN". Chooses the template language (M8). */
  readonly locale: string | null;
  /** IANA zone, e.g. "Asia/Kolkata". Quiet hours (M8) are in the person's local time. */
  readonly timezone: string | null;
  readonly createdAt: Date;
}
