/**
 * A refresh token as stored: never the token itself, only its hash.
 *
 * The idea in one paragraph: the access token is short-lived (15 minutes) and cannot be revoked.
 * The refresh token lives much longer (30 days) and is used for ONE thing: getting a new access
 * token. Because it is checked against the database every time, it can be revoked: on logout,
 * or when it is stolen.
 *
 * Rotation: every use retires the token and issues a new one in the same FAMILY (all the tokens
 * descended from one login). If a retired token is ever presented again, two parties hold
 * copies of it, the real user and someone else, and we cannot tell which is which. So the whole
 * family is revoked and both must sign in again. That is "reuse detection".
 */
import type {
  MemberId,
  OrganizationId,
  RefreshTokenFamilyId,
  RefreshTokenId,
} from '../shared/ids.js';

export interface RefreshToken {
  readonly id: RefreshTokenId;
  readonly memberId: MemberId;
  readonly familyId: RefreshTokenFamilyId;
  /** A hash of the token the client holds. A stolen database therefore holds no usable token. */
  readonly tokenHash: string;
  readonly expiresAt: Date;
  /** Set when the token is rotated or its family revoked. A revoked token never works again. */
  readonly revokedAt: Date | undefined;
  readonly createdAt: Date;
}

/**
 * What a lookup returns: the token, plus the organization of its member. The table has no
 * organization_id (the plan scopes it through member_id), but issuing the next access token
 * needs the organization, so the adapter reads it through the member.
 */
export interface OwnedRefreshToken {
  readonly token: RefreshToken;
  readonly organizationId: OrganizationId;
}
