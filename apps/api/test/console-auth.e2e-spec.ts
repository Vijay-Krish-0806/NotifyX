/**
 * Console sign-up, login and the session it opens, over real HTTP, against the real AppModule
 * (real guards, real BearerSessionAuthenticator, real tokens) with in-memory storage.
 *
 * Every /console/auth call carries `Origin: <dashboard>`, as the browser would add it: without
 * it, DashboardOriginGuard refuses the request (see the 'Origin check' tests).
 */
import type { INestApplication } from '@nestjs/common';
import { SignJWT } from 'jose';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, TEST_CONFIG, withoutRequestId } from './test-app.js';
import type { InMemoryUnitOfWork } from './fakes/in-memory-unit-of-work.js';

const PASSWORD = 'correct horse battery staple';
const UUID = /^[0-9a-f-]{36}$/;
// Three base64url parts joined by dots: header.payload.signature.
const JWT = /^[\w-]+\.[\w-]+\.[\w-]+$/;
const SESSION_CHALLENGE = 'Bearer realm="notifyx-console"';
const REFRESH_COOKIE = 'notifyx_refresh';
const DASHBOARD = TEST_CONFIG.dashboard.origin;
// What the browser sends to delete a cookie: the same name with an expiry in the past.
const CLEARED = /Expires=Thu, 01 Jan 1970/;

/** The Set-Cookie line for the refresh cookie, if the response set one. */
function refreshSetCookie(headers: Record<string, unknown>): string | undefined {
  const lines = headers['set-cookie'];
  return Array.isArray(lines)
    ? (lines as string[]).find((line) => line.startsWith(`${REFRESH_COOKIE}=`))
    : undefined;
}

/** Just the value of the refresh cookie, as the browser would send it back. */
function refreshCookieValue(headers: Record<string, unknown>): string {
  return (
    refreshSetCookie(headers)
      ?.split(';')[0]
      ?.slice(REFRESH_COOKIE.length + 1) ?? ''
  );
}

interface LoginBody {
  readonly accessToken: string;
  readonly tokenType: string;
  readonly expiresIn: number;
}

describe('console auth', () => {
  let app: INestApplication<App>;
  let unitOfWork: InMemoryUnitOfWork;

  beforeAll(async () => {
    ({ app, unitOfWork } = await createTestApp());
  });

  afterAll(async () => {
    await app.close();
  });

  /** A POST to /console/auth/<path> as the dashboard page would send it. */
  const authPost = (path: string, cookieValue?: string) => {
    const call = request(app.getHttpServer())
      .post(`/console/auth/${path}`)
      .set('Origin', DASHBOARD);
    return cookieValue === undefined
      ? call
      : call.set('Cookie', `${REFRESH_COOKIE}=${cookieValue}`);
  };
  const register = (body: object) => authPost('register').send(body);
  const login = (body: object) => authPost('login').send(body);
  const refresh = (cookieValue?: string) => authPost('refresh', cookieValue);
  const logout = (cookieValue?: string) => authPost('logout', cookieValue);
  const me = (authorization?: string) => {
    const call = request(app.getHttpServer()).get('/console/me');
    return authorization === undefined ? call : call.set('Authorization', authorization);
  };
  const memberWithEmail = (email: string) =>
    [...unitOfWork.membersByEmail.values()].find((candidate) => candidate.email === email);

  describe('POST /console/auth/register', () => {
    it('creates an organization and its first member without any credential', async () => {
      const response = await register({
        organizationName: 'Acme',
        email: 'owner@acme.example',
        password: PASSWORD,
      });

      const body = response.body as { organizationId: unknown; memberId: unknown };
      expect(response.status).toBe(201);
      expect(body.organizationId).toMatch(UUID);
      expect(body.memberId).toMatch(UUID);
    });

    it('answers 409 when the email already has an account, whatever its capitals', async () => {
      await register({ organizationName: 'Acme', email: 'taken@acme.example', password: PASSWORD });

      const response = await register({
        organizationName: 'Other',
        email: 'TAKEN@acme.example',
        password: PASSWORD,
      });

      expect(response.status).toBe(409);
      // The domain error's own code reaches the caller: core named it, the edge only added 409.
      expect(response.body).toMatchObject({ code: 'account.email_already_registered' });
    });

    it('rejects a password shorter than 15 characters, naming the field', async () => {
      const response = await register({
        organizationName: 'Acme',
        email: 'short@acme.example',
        password: 'Tr0ub4dor&3!',
      });

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({
        code: 'request.invalid_body',
        errors: [{ pointer: '#/password', detail: 'Must be at least 15 characters' }],
      });
    });

    it('never echoes the submitted password in an error', async () => {
      const response = await register({
        organizationName: '',
        email: 'not-an-email',
        password: 'short-secret',
      });

      expect(response.status).toBe(400);
      expect(response.text).not.toContain('short-secret');
    });

    it('accepts a long passphrase with no digits or symbols', async () => {
      const response = await register({
        organizationName: 'Acme',
        email: 'passphrase@acme.example',
        password: 'the quick brown fox jumps over the lazy dog',
      });

      expect(response.status).toBe(201);
    });

    it('counts characters, not bytes: 15 emoji are a valid length', async () => {
      const response = await register({
        organizationName: 'Acme',
        email: 'emoji@acme.example',
        password: '🔒'.repeat(15),
      });

      expect(response.status).toBe(201);
    });
  });

  describe('POST /console/auth/login', () => {
    beforeAll(async () => {
      await register({
        organizationName: 'Globex',
        email: 'hank@globex.example',
        password: PASSWORD,
      });
    });

    it('answers the right email and password with a Bearer access token', async () => {
      const response = await login({ email: 'Hank@Globex.example', password: PASSWORD });

      const body = response.body as LoginBody;
      expect(response.status).toBe(200);
      expect(body.accessToken).toMatch(JWT);
      expect(body.tokenType).toBe('Bearer');
      expect(body.expiresIn).toBe(TEST_CONFIG.auth.accessTokenTtlSeconds);
    });

    it('sets the refresh token as an HttpOnly, SameSite=Strict, Secure cookie on the auth path only', async () => {
      const response = await login({ email: 'hank@globex.example', password: PASSWORD });

      const cookie = refreshSetCookie(response.headers) ?? '';
      expect(cookie).toMatch(/; HttpOnly/);
      expect(cookie).toMatch(/; SameSite=Strict/);
      expect(cookie).toMatch(/; Secure/);
      expect(cookie).toMatch(/; Path=\/console\/auth;/);
      expect(cookie).toMatch(/; Expires=/);
    });

    it('keeps the refresh token out of the body, where page scripts could read it', async () => {
      const response = await login({ email: 'hank@globex.example', password: PASSWORD });

      expect(response.text).not.toContain(refreshCookieValue(response.headers));
    });

    it('sets no cookie when the password is wrong', async () => {
      const response = await login({ email: 'hank@globex.example', password: 'wrong password!' });

      expect(refreshSetCookie(response.headers)).toBeUndefined();
    });

    it('forbids caches from storing the response that carries the token', async () => {
      const response = await login({ email: 'hank@globex.example', password: PASSWORD });

      expect(response.headers['cache-control']).toBe('no-store');
    });

    it('answers a wrong password and an unknown email identically', async () => {
      const wrongPassword = await login({
        email: 'hank@globex.example',
        password: 'wrong password!',
      });
      const unknownEmail = await login({ email: 'nobody@globex.example', password: PASSWORD });

      expect(wrongPassword.status).toBe(401);
      expect(unknownEmail.status).toBe(401);
      expect(wrongPassword.body).toMatchObject({ code: 'auth.invalid_credentials' });
      expect(withoutRequestId(wrongPassword.body)).toEqual(withoutRequestId(unknownEmail.body));
    });

    it('rejects a body without a password as invalid, not as a failed login', async () => {
      const response = await login({ email: 'hank@globex.example' });

      expect(response.status).toBe(400);
    });
  });

  describe('GET /console/me', () => {
    let accessToken: string;

    beforeAll(async () => {
      await register({
        organizationName: 'Initech',
        email: 'peter@initech.example',
        password: PASSWORD,
      });
      const response = await login({ email: 'peter@initech.example', password: PASSWORD });
      ({ accessToken } = response.body as LoginBody);
    });

    it('names the member and organization the access token belongs to', async () => {
      const response = await me(`Bearer ${accessToken}`);

      const member = memberWithEmail('peter@initech.example');
      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        organizationId: member?.organizationId,
        memberId: member?.id,
        email: 'peter@initech.example',
        organizationName: 'Initech',
      });
    });

    it('accepts the scheme name in any case, as HTTP requires', async () => {
      const response = await me(`bearer ${accessToken}`);

      expect(response.status).toBe(200);
    });

    it('answers 401 with a Bearer challenge when no token is sent', async () => {
      const response = await me();

      expect(response.status).toBe(401);
      expect(response.headers['www-authenticate']).toBe(SESSION_CHALLENGE);
    });

    it('rejects a token signed with another secret exactly like a missing one', async () => {
      const forged = await new SignJWT({ org: 'any-organization' })
        .setProtectedHeader({ alg: 'HS256', typ: 'at+jwt' })
        .setIssuer('notifyx-api')
        .setAudience('notifyx-console')
        .setSubject('any-member')
        .setIssuedAt()
        .setExpirationTime('15m')
        .sign(new TextEncoder().encode('an-attackers-guess-at-the-secret-32b'));

      const withForged = await me(`Bearer ${forged}`);
      const without = await me();

      expect(withForged.status).toBe(401);
      expect(withoutRequestId(withForged.body)).toEqual(withoutRequestId(without.body));
    });

    it.each([
      ['another scheme', 'Basic cGV0ZXI6c2VjcmV0'],
      ['the scheme without a token', 'Bearer'],
      ['two tokens', 'Bearer aaa.bbb.ccc ddd.eee.fff'],
      ['a token that is not a JWT', 'Bearer not-a-jwt'],
    ])('rejects %s', async (_case, authorization) => {
      const response = await me(authorization);

      expect(response.status).toBe(401);
    });
  });

  describe('POST /console/auth/refresh', () => {
    let loginCookie: string;

    beforeAll(async () => {
      await register({
        organizationName: 'Umbrella',
        email: 'alice@umbrella.example',
        password: PASSWORD,
      });
    });

    beforeEach(async () => {
      // A fresh login (a new token family) for every test.
      const response = await login({ email: 'alice@umbrella.example', password: PASSWORD });
      loginCookie = refreshCookieValue(response.headers);
    });

    it('trades the cookie for a working access token and a new cookie', async () => {
      const response = await refresh(loginCookie);

      const { accessToken } = response.body as LoginBody;
      expect(response.status).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(refreshCookieValue(response.headers)).not.toBe(loginCookie);
      expect((await me(`Bearer ${accessToken}`)).status).toBe(200);
    });

    it('refuses a replayed cookie, clears it, and signs out the whole login', async () => {
      const rotated = await refresh(loginCookie);
      const newestCookie = refreshCookieValue(rotated.headers);

      const replay = await refresh(loginCookie);
      const afterTheft = await refresh(newestCookie);

      expect(replay.status).toBe(401);
      expect(refreshSetCookie(replay.headers)).toMatch(CLEARED);
      expect(afterTheft.status).toBe(401);
    });

    it('answers 401 without a cookie', async () => {
      const response = await refresh();

      expect(response.status).toBe(401);
    });

    it('answers 401 for a cookie that was never issued', async () => {
      const response = await refresh('A'.repeat(43));

      expect(response.status).toBe(401);
    });
  });

  describe('POST /console/auth/logout', () => {
    beforeAll(async () => {
      await register({
        organizationName: 'Hooli',
        email: 'gavin@hooli.example',
        password: PASSWORD,
      });
    });

    const loginCookie = async () =>
      refreshCookieValue(
        (await login({ email: 'gavin@hooli.example', password: PASSWORD })).headers,
      );

    it('answers 204, clears the cookie, and the login can no longer refresh', async () => {
      const cookie = await loginCookie();

      const response = await logout(cookie);

      expect(response.status).toBe(204);
      expect(refreshSetCookie(response.headers)).toMatch(CLEARED);
      expect((await refresh(cookie)).status).toBe(401);
    });

    it('also ends the tokens the login rotated into, not only the one presented', async () => {
      const first = await loginCookie();
      const newest = refreshCookieValue((await refresh(first)).headers);

      // A browser that kept the old cookie (or a thief holding it) signs the login out.
      await logout(first);

      expect((await refresh(newest)).status).toBe(401);
    });

    it('leaves the same member signed in on another device', async () => {
      const laptop = await loginCookie();
      const phone = await loginCookie();

      await logout(laptop);

      expect((await refresh(phone)).status).toBe(200);
    });

    it.each([
      ['no cookie', undefined],
      ['a cookie that was never issued', 'A'.repeat(43)],
      ['a malformed cookie', 'not-a-token'],
    ])('answers 204 and clears the cookie with %s', async (_case, cookie) => {
      const response = await logout(cookie);

      expect(response.status).toBe(204);
      expect(refreshSetCookie(response.headers)).toMatch(CLEARED);
    });
  });

  describe('Origin check (CSRF)', () => {
    let cookie: string;

    beforeAll(async () => {
      await register({
        organizationName: 'Stark',
        email: 'tony@stark.example',
        password: PASSWORD,
      });
    });

    beforeEach(async () => {
      cookie = refreshCookieValue(
        (await login({ email: 'tony@stark.example', password: PASSWORD })).headers,
      );
    });

    /** The same POST, but as a page on `origin` (or a non-browser client, if undefined). */
    const postFrom = (origin: string | undefined, path: string) => {
      const call = request(app.getHttpServer())
        .post(`/console/auth/${path}`)
        .set('Cookie', `${REFRESH_COOKIE}=${cookie}`);
      return origin === undefined ? call : call.set('Origin', origin);
    };

    it.each([
      ['another site', 'https://evil.example'],
      ['a look-alike host', `${DASHBOARD}.evil.example`],
      ['the dashboard host on another port', 'http://127.0.0.1:3002'],
      ['an opaque origin (sandboxed frame)', 'null'],
      ['no Origin header', undefined],
    ])('refuses a refresh from %s with 403, and the cookie still works', async (_case, origin) => {
      const forged = await postFrom(origin, 'refresh');

      expect(forged.status).toBe(403);
      // The forged request changed nothing: no rotation happened, so the real one succeeds.
      expect((await refresh(cookie)).status).toBe(200);
    });

    it('refuses a cross-site logout, so another site cannot sign the member out', async () => {
      const forged = await postFrom('https://evil.example', 'logout');

      expect(forged.status).toBe(403);
      expect((await refresh(cookie)).status).toBe(200);
    });

    it('refuses a cross-site login form (login CSRF), setting no cookie', async () => {
      // An HTML form posts urlencoded, not JSON; Express parses both, so the guard is what
      // stops it.
      const forged = await request(app.getHttpServer())
        .post('/console/auth/login')
        .set('Origin', 'https://evil.example')
        .type('form')
        .send({ email: 'tony@stark.example', password: PASSWORD });

      expect(forged.status).toBe(403);
      expect(refreshSetCookie(forged.headers)).toBeUndefined();
    });
  });
});
