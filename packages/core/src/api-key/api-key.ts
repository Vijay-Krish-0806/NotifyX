/**
 * An API key as stored: a name, the visible start of the key, and a hash. Never the key.
 *
 * An API key is how a customer's SERVER proves who it is when it calls /v1/*: no browser, no
 * person typing a password, just a long random secret sent with every request. That makes it
 * the most valuable thing we hand out, so:
 * - The full key is shown ONCE, in the response that creates it. We cannot show it again,
 *   because we never stored it: a stolen database or backup contains no working key.
 * - The prefix (the visible start, e.g. "nx_live_7Hq2LmX9aB3k") is stored in plain text. It is
 *   not secret, which is what lets the dashboard list keys ("which one is this?") and lets the
 *   gateway find a key's row without knowing the secret (step 3b).
 * - A leaked key is revoked, not deleted: the row stays, so logs and audits can still say
 *   which key made a request.
 *
 * An API key belongs to an ORGANIZATION, not to the member who created it: a customer's
 * production server must keep working when that employee leaves.
 */
import type { ApiKeyId, OrganizationId } from '../shared/ids.js';

export interface ApiKey {
  readonly id: ApiKeyId;
  readonly organizationId: OrganizationId;
  /** A label the member chose, e.g. "production server". */
  readonly name: string;
  /** The visible start of the key. Unique across all tenants; safe to show. */
  readonly keyPrefix: string;
  /** SHA-256 of the full key. */
  readonly keyHash: string;
  /** When a request last used it (step 3b), to spot keys nobody uses anymore. */
  readonly lastUsedAt: Date | undefined;
  /** Set once; a revoked key never works again. */
  readonly revokedAt: Date | undefined;
  readonly createdAt: Date;
}
