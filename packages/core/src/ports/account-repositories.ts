/**
 * Ports: store and find organizations and members.
 */
import type { Member, Organization } from '../account/account.js';
import type { EmailAddress } from '../account/email-address.js';

export interface OrganizationRepository {
  add(organization: Organization): Promise<void>;
}

export interface MemberRepository {
  /** Inserts a new member. Throws EmailAlreadyRegisteredError if the email is taken. */
  add(member: Member): Promise<void>;

  /**
   * The member with this email, in ANY organization, or undefined.
   *
   * The one lookup that is deliberately not tenant-scoped: at login the caller has not proven
   * a tenant yet, the email is what tells us which one. Use it only for sign-in. Everything
   * after sign-in takes the organization from the authenticated TenantContext.
   */
  findByEmail(email: EmailAddress): Promise<Member | undefined>;
}
