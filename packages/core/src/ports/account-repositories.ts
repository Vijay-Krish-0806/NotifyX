/**
 * Ports: store and find organizations and members.
 */
import type { Member, Organization } from '../account/account.js';
import type { EmailAddress } from '../account/email-address.js';
import type { MemberId, OrganizationId } from '../shared/ids.js';

export interface OrganizationRepository {
  add(organization: Organization): Promise<void>;

  /**
   * The organization, or undefined. Callers pass the organizationId of the authenticated
   * TenantContext, so this only ever reads the caller's own organization.
   */
  findById(id: OrganizationId): Promise<Organization | undefined>;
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

  /**
   * The member with this ID, but only if they belong to this organization; otherwise
   * undefined. Both values come from the TenantContext; requiring the organization too means a
   * mixed-up ID can never return another tenant's member.
   */
  findInOrganization(organizationId: OrganizationId, id: MemberId): Promise<Member | undefined>;
}
