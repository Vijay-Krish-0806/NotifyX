/**
 * Port: store, find and revoke refresh tokens. Used only by the gateway.
 */
import type { OwnedRefreshToken, RefreshToken } from '../account/refresh-token.js';
import type { RefreshTokenFamilyId, RefreshTokenId } from '../shared/ids.js';

export interface RefreshTokenRepository {
  add(token: RefreshToken): Promise<void>;

  /**
   * The token with this hash, revoked or not, or undefined. Like findByEmail, it is not
   * tenant-scoped: the token is what proves the tenant.
   */
  findByHash(tokenHash: string): Promise<OwnedRefreshToken | undefined>;

  /**
   * Marks ONE token revoked, but only if it is not revoked yet. Returns true if this call
   * revoked it, false if it already was.
   *
   * The boolean is what makes rotation safe under concurrency. Two requests holding the same
   * token can both read it as "not revoked"; only one of them can then flip it, and the loser
   * learns it lost. A plain "set revoked_at" would let both win and both get a new token.
   */
  revokeIfActive(id: RefreshTokenId, at: Date): Promise<boolean>;

  /** Revokes every still-active token of the family. Returns how many it revoked. */
  revokeFamily(familyId: RefreshTokenFamilyId, at: Date): Promise<number>;
}
