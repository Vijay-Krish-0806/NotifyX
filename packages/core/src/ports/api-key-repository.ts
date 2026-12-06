/**
 * Port: store, list and revoke an organization's API keys.
 *
 * Every method the CONSOLE uses to read or change keys takes the organization as its FIRST
 * argument and the adapter puts it in the WHERE clause. That is tenant isolation made
 * structural: there is no method that could return or revoke another tenant's key, so a
 * controller cannot forget the filter. (Adding a key needs no separate argument: the key
 * carries its organizationId, which the caller took from the TenantContext.)
 */
import type { ApiKey } from '../api-key/api-key.js';
import type { ApiKeyId, OrganizationId } from '../shared/ids.js';

/**
 * What revoke found. Three answers, not a boolean, because "revoked now" and "was already
 * revoked" mean different things to an audit log, though the same to the member.
 */
export type ApiKeyRevocation = 'revoked' | 'alreadyRevoked' | 'notFound';

export interface ApiKeyRepository {
  add(key: ApiKey): Promise<void>;

  /** All of the organization's keys, revoked ones included, newest first. */
  listByOrganization(organizationId: OrganizationId): Promise<ApiKey[]>;

  /**
   * Revokes the organization's key with this ID. Another organization's key is 'notFound':
   * the caller cannot tell it exists.
   *
   * An already-revoked key keeps its original revoked_at: that is when it really stopped
   * working, and audits need that moment, not the time of a repeated click.
   */
  revoke(organizationId: OrganizationId, id: ApiKeyId, at: Date): Promise<ApiKeyRevocation>;

  /**
   * The key with this prefix, revoked or not, or undefined. The one method NOT scoped by
   * organization, like findByEmail and findByHash: it runs while authenticating a request,
   * before any tenant is known. The key is what proves the tenant.
   */
  findByPrefix(keyPrefix: string): Promise<ApiKey | undefined>;

  /**
   * Sets last_used_at to `at`, unless it already holds a later time. Several API processes write
   * independently and their writes can arrive out of order; the condition keeps the column from
   * moving backwards.
   */
  recordLastUsed(id: ApiKeyId, at: Date): Promise<void>;
}
