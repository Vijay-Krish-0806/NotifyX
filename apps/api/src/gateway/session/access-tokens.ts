/**
 * Console access tokens: a short-lived JWT that says "this request comes from member M of
 * organization O", issued at login and sent back on every /console/* request as
 * `Authorization: Bearer <token>`.
 *
 * What a JWT is: three base64url parts, `header.payload.signature`. The payload is NOT
 * encrypted; anyone holding the token can decode it (paste one into jwt.io). The signature only
 * proves that WE wrote it and nobody changed it since. So: never put a secret or personal data
 * in the payload. Ours holds two IDs, which are useless without the token itself.
 *
 * Why a signed token and not a session row looked up on every request: verifying is one HMAC
 * computation, no database or Redis round trip, so /console/* keeps working fast even under
 * load. The price is that a token cannot be revoked; it stays valid until `exp`. That is why it
 * lives 15 minutes, and why step 2c adds a refresh token, which IS stored and CAN be revoked.
 *
 * Library: jose 6.2.19 (no dependencies, Web Crypto underneath).
 */
import { Inject, Injectable } from '@nestjs/common';
import {
  type Clock,
  type MemberId,
  type OrganizationId,
  type TenantContext,
  toMemberId,
  toOrganizationId,
} from '@notifyx/core';
import { CLOCK } from '@notifyx/infrastructure';
import { errors, jwtVerify, SignJWT } from 'jose';
import { APP_CONFIG } from '../../config/app-config.module.js';
import type { AppConfig } from '../../config/config.schema.js';

/**
 * HS256 = HMAC with SHA-256: one shared secret both signs and verifies. Right for us because the
 * API is the only party that ever does either. (RS256/ES256, a private key to sign and a public
 * key to verify, matter when OTHER services must verify without being able to sign.)
 */
const ALGORITHM = 'HS256';

/**
 * The "typ" header (RFC 9068 names it for access tokens). If NotifyX later signs another kind of
 * JWT with the same secret (M9's subscriber tokens, for example), checking typ stops one kind
 * from being accepted as the other: "token confusion".
 */
const TOKEN_TYPE = 'at+jwt';

// Who made the token, and who it is for. Checked on every verify, for the same reason as typ.
const ISSUER = 'notifyx-api';
const AUDIENCE = 'notifyx-console';

/**
 * Several API instances may run on machines whose clocks differ by a second or two. Without a
 * little tolerance, a token issued by one could look "not yet valid" or "just expired" to another.
 */
const CLOCK_TOLERANCE_SECONDS = 5;

const MILLISECONDS_PER_SECOND = 1000;

export interface IssuedAccessToken {
  readonly token: string;
  readonly expiresInSeconds: number;
}

export interface AccessTokenSubject {
  readonly memberId: MemberId;
  readonly organizationId: OrganizationId;
}

@Injectable()
export class AccessTokens {
  private readonly key: Uint8Array;
  private readonly ttlSeconds: number;

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    // From the Clock port, not `new Date()`, so a test can move time past `exp` instead of
    // waiting 15 minutes.
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    // HMAC works on bytes; the secret's UTF-8 bytes are the key (config checked: >= 32 bytes).
    this.key = new TextEncoder().encode(config.auth.jwtSecret);
    this.ttlSeconds = config.auth.accessTokenTtlSeconds;
  }

  async issue(subject: AccessTokenSubject): Promise<IssuedAccessToken> {
    // JWT times are whole seconds since 1970 (NumericDate, RFC 7519), not milliseconds.
    const issuedAt = Math.floor(this.clock.now().getTime() / MILLISECONDS_PER_SECOND);

    // "sub" (subject) is the standard claim for "who this token is about". "org" is ours.
    const token = await new SignJWT({ org: subject.organizationId })
      .setProtectedHeader({ alg: ALGORITHM, typ: TOKEN_TYPE })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setSubject(subject.memberId)
      .setIssuedAt(issuedAt)
      .setExpirationTime(issuedAt + this.ttlSeconds)
      .sign(this.key);

    return { token, expiresInSeconds: this.ttlSeconds };
  }

  /**
   * The tenant the token names, or undefined if the token is not one we issued and still valid:
   * bad signature, expired, wrong type/issuer/audience, malformed. All of those are a normal
   * "no", so they return undefined and the guard answers 401.
   *
   * Anything else (a bug, an unexpected error) is rethrown, and the guard turns it into a 500:
   * an error must never be mistaken for "valid", and hiding it as a 401 would hide the bug.
   */
  async verify(token: string): Promise<TenantContext | undefined> {
    let claims: { readonly sub?: string; readonly org?: unknown };
    try {
      const verified = await jwtVerify(token, this.key, {
        // THE most important option. Without it, the token's own header chooses how it is
        // checked. Two classic attacks come from that: alg "none" (jose always refuses it,
        // but older libraries did not), and "algorithm confusion", where a token says HS256
        // and the verifier uses a PUBLIC key as the HMAC secret. Pinning the list means the
        // server decides, never the token.
        algorithms: [ALGORITHM],
        typ: TOKEN_TYPE,
        issuer: ISSUER,
        audience: AUDIENCE,
        // jose checks exp only IF present. A token without exp would never expire, so require it.
        requiredClaims: ['exp', 'iat', 'sub'],
        currentDate: this.clock.now(),
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
      });
      claims = verified.payload;
    } catch (error) {
      // JOSEError is the base class of every "this token is not valid" error jose throws
      // (JWSSignatureVerificationFailed, JWTExpired, JWTClaimValidationFailed, JWSInvalid...).
      if (error instanceof errors.JOSEError) return undefined;
      throw error;
    }

    // The signature proves we wrote this payload, so these checks can only fail if a past
    // version of this code issued a different shape. Refuse rather than guess.
    if (claims.sub === undefined || typeof claims.org !== 'string') return undefined;

    return {
      organizationId: toOrganizationId(claims.org),
      actor: { kind: 'member', memberId: toMemberId(claims.sub) },
    };
  }
}
