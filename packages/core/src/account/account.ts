/**
 * Organization (the tenant) and Member (a person who signs in to the dashboard for it).
 *
 * Plain read-only records, like Notification: they hold data but have no rules to protect yet.
 * They become richer when a milestone needs it (roles, invitations, plan changes).
 */
import type { MemberId, OrganizationId } from '../shared/ids.js';
import type { EmailAddress } from './email-address.js';

export interface Organization {
  readonly id: OrganizationId;
  readonly name: string;
  readonly createdAt: Date;
}

export interface Member {
  readonly id: MemberId;
  readonly organizationId: OrganizationId;
  readonly email: EmailAddress;
  /**
   * The output of a PasswordHasher, never the password. It includes the algorithm, its cost
   * settings and the salt, so a hash made with older settings can still be verified.
   */
  readonly passwordHash: string;
  readonly createdAt: Date;
}
