/**
 * Console refresh tokens: issue one at login, rotate it on every refresh, detect reuse, and
 * end the family at logout.
 * (core's account/refresh-token.ts explains the idea; this file is the mechanics.)
 *
 * The token the client holds is 32 random bytes. The database holds only its SHA-256 hash.
 * Why SHA-256 here when passwords need slow argon2id: argon2id is slow to make GUESSING
 * expensive, which matters because people choose guessable passwords. Nobody can guess 256
 * random bits, so the slowness would buy nothing and cost ~30 ms per refresh. The hash still
 * matters: a stolen database backup contains no token that works.
 *
 * No constant-time comparison is needed either: we look the token up BY its hash. An attacker
 * timing that lookup could at best learn something about the hash of a value they chose
 * themselves, which tells them nothing about any real token.
 */
import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  type Clock,
  type IdGenerator,
  type MemberId,
  type RefreshTokenFamilyId,
  type RefreshTokenRepository,
  toRefreshTokenFamilyId,
  toRefreshTokenId,
  type UnitOfWork,
} from '@notifyx/core';
import { CLOCK, ID_GENERATOR, UNIT_OF_WORK } from '@notifyx/infrastructure';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { APP_CONFIG } from '../../config/app-config.module.js';
import type { AppConfig } from '../../config/config.schema.js';
import type { AccessTokenSubject } from './access-tokens.js';

// 256 bits from the OS's cryptographic random source: as hard to guess as the JWT secret.
const TOKEN_BYTES = 32;
// 32 bytes in base64url (no padding) are always 43 characters from this alphabet. Anything else
// cannot be one of ours, so it is refused without a database query.
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;
const MILLISECONDS_PER_DAY = 86_400_000;

export interface IssuedRefreshToken {
  /** The secret for the client. Never stored, never logged. */
  readonly token: string;
  readonly expiresAt: Date;
}

export type RotationOutcome =
  | {
      readonly kind: 'rotated';
      readonly refreshToken: IssuedRefreshToken;
      readonly subject: AccessTokenSubject;
    }
  /** A token that was already used came back: the family is now revoked. */
  | { readonly kind: 'reused' }
  /** Unknown, malformed or expired. */
  | { readonly kind: 'invalid' };

@Injectable()
export class RefreshTokens {
  private readonly ttlMilliseconds: number;

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
    @InjectPinoLogger(RefreshTokens.name) private readonly logger: PinoLogger,
  ) {
    this.ttlMilliseconds = config.auth.refreshTokenTtlDays * MILLISECONDS_PER_DAY;
  }

  /** A fresh login: the first token of a new family. */
  startFamily(memberId: MemberId): Promise<IssuedRefreshToken> {
    const familyId = toRefreshTokenFamilyId(this.ids.newId());
    return this.unitOfWork.run(({ refreshTokens }) =>
      this.issueInto(refreshTokens, memberId, familyId),
    );
  }

  /**
   * Trades a refresh token for its successor. Read, check, revoke and insert run in ONE
   * transaction, so a crash can never leave the old token revoked without a new one (the user
   * would be signed out) or both active (two valid tokens from one).
   *
   * The reuse branch writes (it revokes the family) and still reports failure. It returns an
   * outcome instead of throwing on purpose: a throw would roll the transaction back and undo
   * the very revocation that protects the user.
   */
  async rotate(presented: string): Promise<RotationOutcome> {
    if (!TOKEN_FORMAT.test(presented)) return { kind: 'invalid' };
    const now = this.clock.now();

    return this.unitOfWork.run(async ({ refreshTokens }) => {
      const found = await refreshTokens.findByHash(hashOf(presented));
      if (found === undefined) return { kind: 'invalid' };
      const { token, organizationId } = found;

      // Checked before expiry: a used token coming back is a theft signal even if it has
      // expired since, and the rest of its family may still be alive.
      if (token.revokedAt !== undefined) {
        return this.revokeFamilyOnReuse(refreshTokens, token.familyId, token.memberId, now);
      }
      if (token.expiresAt.getTime() <= now.getTime()) return { kind: 'invalid' };

      // Another request may have used this same token a moment ago. Only one can revoke it;
      // the loser is, by definition, a second use of one token: reuse.
      if (!(await refreshTokens.revokeIfActive(token.id, now))) {
        return this.revokeFamilyOnReuse(refreshTokens, token.familyId, token.memberId, now);
      }

      const refreshToken = await this.issueInto(refreshTokens, token.memberId, token.familyId);
      return {
        kind: 'rotated',
        refreshToken,
        subject: { memberId: token.memberId, organizationId },
      };
    });
  }

  /**
   * Logout: revokes every token of the presented token's family, so this login can never be
   * refreshed again, whichever token of the family someone still holds (the browser's, or a
   * copy a thief took). Other logins of the same member (another device) are left alone.
   *
   * It does not matter whether the presented token is still active: a revoked or expired token
   * of the family still names the family to end. A token we never issued ends nothing.
   * Access tokens already handed out keep working until they expire (at most
   * ACCESS_TOKEN_TTL_SECONDS): they are checked by signature, not against this table.
   */
  async endFamily(presented: string): Promise<void> {
    if (!TOKEN_FORMAT.test(presented)) return;
    const now = this.clock.now();

    await this.unitOfWork.run(async ({ refreshTokens }) => {
      const found = await refreshTokens.findByHash(hashOf(presented));
      if (found === undefined) return;
      const { familyId, memberId } = found.token;
      const revoked = await refreshTokens.revokeFamily(familyId, now);
      // 'info', not 'warn': signing out is normal. The IDs let support answer "was I logged
      // out, and when?". Never the token.
      this.logger.info({ familyId, memberId, revokedTokens: revoked }, 'Session ended by logout');
    });
  }

  private async issueInto(
    refreshTokens: RefreshTokenRepository,
    memberId: MemberId,
    familyId: RefreshTokenFamilyId,
  ): Promise<IssuedRefreshToken> {
    const now = this.clock.now();
    const token = randomBytes(TOKEN_BYTES).toString('base64url');
    // Each new token gets the full lifetime again ("sliding" expiry): an active member stays
    // signed in; one who is away longer than the lifetime must sign in again.
    const expiresAt = new Date(now.getTime() + this.ttlMilliseconds);

    await refreshTokens.add({
      id: toRefreshTokenId(this.ids.newId()),
      memberId,
      familyId,
      tokenHash: hashOf(token),
      expiresAt,
      revokedAt: undefined,
      createdAt: now,
    });
    return { token, expiresAt };
  }

  private async revokeFamilyOnReuse(
    refreshTokens: RefreshTokenRepository,
    familyId: RefreshTokenFamilyId,
    memberId: MemberId,
    now: Date,
  ): Promise<RotationOutcome> {
    const revoked = await refreshTokens.revokeFamily(familyId, now);
    // A security event worth an alert, so 'warn' with IDs to investigate. Never the token.
    this.logger.warn(
      { familyId, memberId, revokedTokens: revoked },
      'Refresh token reuse detected: family revoked',
    );
    return { kind: 'reused' };
  }
}

function hashOf(token: string): string {
  return createHash('sha256').update(token).digest('base64url');
}
