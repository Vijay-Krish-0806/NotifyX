/**
 * Port: store, find and delete an organization's end users, addressed by the customer's own ID.
 *
 * Every method takes the organization as its own argument (or, for upsert, inside the end user,
 * which the caller built from the TenantContext), and the adapter puts it in every WHERE clause.
 * There is no method that could reach another tenant's end user.
 */
import type { EndUser } from '../end-user/end-user.js';
import type { OrganizationId } from '../shared/ids.js';

/**
 * What upsert did. The caller needs to know, because HTTP answers differently: 201 Created for a
 * new end user, 200 OK for a replaced one.
 */
export interface EndUserUpsert {
  readonly outcome: 'created' | 'updated';
  /** The end user as now stored. On 'updated' it keeps its original id and createdAt. */
  readonly endUser: EndUser;
}

export type EndUserRemoval = 'deleted' | 'notFound';

export interface EndUserRepository {
  /**
   * Stores `candidate`: inserts it if the organization has no end user with its externalId,
   * otherwise replaces that end user's contact fields (email, phone, locale, timezone) with the
   * candidate's. The candidate's id and createdAt are used only when it is inserted.
   *
   * Atomic against concurrent calls for the same externalId: two parallel upserts produce one
   * row, one 'created' and one 'updated', never a unique-key error. "Look it up, then insert if
   * missing" in application code cannot promise that: both callers can see "missing".
   */
  upsert(candidate: EndUser): Promise<EndUserUpsert>;

  /** The end user, or undefined if this organization has none with that externalId. */
  findByExternalId(
    organizationId: OrganizationId,
    externalId: string,
  ): Promise<EndUser | undefined>;

  /**
   * Deletes the end user. 'notFound' if this organization has none with that externalId,
   * including when another organization does: the caller cannot tell it exists.
   *
   * @throws EndUserHasNotificationsError if notifications point at the end user.
   */
  remove(organizationId: OrganizationId, externalId: string): Promise<EndUserRemoval>;
}
