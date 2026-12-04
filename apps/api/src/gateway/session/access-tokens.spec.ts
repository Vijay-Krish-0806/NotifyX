import { type TenantContext, toMemberId, toOrganizationId } from '@notifyx/core';
import { base64url, decodeJwt, type JWTHeaderParameters, SignJWT, UnsecuredJWT } from 'jose';
import { beforeEach, describe, expect, it } from 'vitest';
import { TEST_CONFIG } from '../../../test/test-app.js';
import { AccessTokens } from './access-tokens.js';

const ISSUED_AT = new Date('2026-12-04T10:00:00.000Z');
const TTL_SECONDS = TEST_CONFIG.auth.accessTokenTtlSeconds;
const SECRET = new TextEncoder().encode(TEST_CONFIG.auth.jwtSecret);
const SUBJECT = {
  memberId: toMemberId('0193a0b0-0000-7000-8000-000000000001'),
  organizationId: toOrganizationId('0193a0b0-0000-7000-8000-0000000000aa'),
};
const TENANT: TenantContext = {
  organizationId: SUBJECT.organizationId,
  actor: { kind: 'member', memberId: SUBJECT.memberId },
};

const secondsAfterIssue = (seconds: number): Date => new Date(ISSUED_AT.getTime() + seconds * 1000);

/**
 * Signs a token the way an attacker or a buggy issuer might: every part valid by default, so each
 * test changes exactly one thing.
 */
function forge(
  overrides: {
    header?: Partial<JWTHeaderParameters>;
    claims?: Record<string, unknown>;
    key?: Uint8Array;
    withoutExpiry?: boolean;
  } = {},
): Promise<string> {
  const iat = Math.floor(ISSUED_AT.getTime() / 1000);
  const claims = {
    iss: 'notifyx-api',
    aud: 'notifyx-console',
    sub: SUBJECT.memberId,
    org: SUBJECT.organizationId,
    iat,
    ...(overrides.withoutExpiry === true ? {} : { exp: iat + TTL_SECONDS }),
    ...overrides.claims,
  };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'HS256', typ: 'at+jwt', ...overrides.header })
    .sign(overrides.key ?? SECRET);
}

describe('AccessTokens', () => {
  let now: Date;
  let tokens: AccessTokens;

  beforeEach(() => {
    now = ISSUED_AT;
    tokens = new AccessTokens(TEST_CONFIG, { now: () => now });
  });

  it('verifies a token it issued and returns the member and organization in it', async () => {
    const { token } = await tokens.issue(SUBJECT);

    await expect(tokens.verify(token)).resolves.toEqual(TENANT);
  });

  it('issues a token that expires after the configured lifetime', async () => {
    const { token, expiresInSeconds } = await tokens.issue(SUBJECT);

    const { iat, exp } = decodeJwt(token);
    expect(expiresInSeconds).toBe(TTL_SECONDS);
    expect(exp).toBe((iat ?? 0) + TTL_SECONDS);
  });

  it('puts no secret in the readable payload, only the two IDs and standard claims', async () => {
    const { token } = await tokens.issue(SUBJECT);

    expect(Object.keys(decodeJwt(token)).sort()).toEqual(
      ['aud', 'exp', 'iat', 'iss', 'org', 'sub'].sort(),
    );
  });

  it('still accepts a token a few seconds past expiry (clock skew between servers)', async () => {
    const { token } = await tokens.issue(SUBJECT);

    now = secondsAfterIssue(TTL_SECONDS + 4);

    await expect(tokens.verify(token)).resolves.toEqual(TENANT);
  });

  it('refuses an expired token', async () => {
    const { token } = await tokens.issue(SUBJECT);

    now = secondsAfterIssue(TTL_SECONDS + 6);

    await expect(tokens.verify(token)).resolves.toBeUndefined();
  });

  it('refuses a token signed with a different secret', async () => {
    const token = await forge({
      key: new TextEncoder().encode('someone-elses-secret-that-is-32-bytes'),
    });

    await expect(tokens.verify(token)).resolves.toBeUndefined();
  });

  it('refuses a token whose payload was changed after signing (another organization)', async () => {
    const { token } = await tokens.issue(SUBJECT);
    const [header, payload, signature] = token.split('.');
    const claims = JSON.parse(new TextDecoder().decode(base64url.decode(payload ?? ''))) as object;
    const tampered = base64url.encode(JSON.stringify({ ...claims, org: 'victim-organization' }));

    await expect(tokens.verify(`${header ?? ''}.${tampered}.${signature ?? ''}`)).resolves.toBe(
      undefined,
    );
  });

  it('refuses an unsigned token (alg "none")', async () => {
    const token = new UnsecuredJWT({ sub: SUBJECT.memberId, org: SUBJECT.organizationId })
      .setIssuer('notifyx-api')
      .setAudience('notifyx-console')
      .setIssuedAt(ISSUED_AT)
      .setExpirationTime(secondsAfterIssue(TTL_SECONDS))
      .encode();

    await expect(tokens.verify(token)).resolves.toBeUndefined();
  });

  it('refuses a token signed with the right secret but another algorithm (HS512)', async () => {
    const token = await forge({ header: { alg: 'HS512' } });

    await expect(tokens.verify(token)).resolves.toBeUndefined();
  });

  it('refuses a different kind of token signed with the same secret (wrong typ)', async () => {
    const token = await forge({ header: { typ: 'subscriber+jwt' } });

    await expect(tokens.verify(token)).resolves.toBeUndefined();
  });

  it('refuses a token meant for another audience', async () => {
    const token = await forge({ claims: { aud: 'notifyx-public-api' } });

    await expect(tokens.verify(token)).resolves.toBeUndefined();
  });

  it('refuses a token without an expiry, which would otherwise never expire', async () => {
    const token = await forge({ withoutExpiry: true });

    await expect(tokens.verify(token)).resolves.toBeUndefined();
  });

  it('refuses a correctly signed token that names no organization', async () => {
    const token = await forge({ claims: { org: undefined } });

    await expect(tokens.verify(token)).resolves.toBeUndefined();
  });

  it.each(['', 'not-a-jwt', 'a.b.c'])('refuses the malformed token %j', async (token) => {
    await expect(tokens.verify(token)).resolves.toBeUndefined();
  });
});
