/**
 * The refresh token travels in a cookie; this file is the one place that knows its name, path
 * and flags, so login, refresh and logout cannot disagree.
 *
 * Every flag is a defence:
 * - HttpOnly: page JavaScript cannot read it. If an attacker injects script into the dashboard
 *   (XSS), they can misuse the page while it is open, but cannot copy the 30-day token away.
 * - SameSite=Strict: the browser sends it only on requests that start from our own site. A form
 *   on evil.example that posts to /console/auth/refresh arrives WITHOUT the cookie. This is the
 *   main CSRF defence; 2c-2 adds an Origin check as a second layer.
 * - Path=/console/auth: sent only to the auth endpoints, not with every API call. Fewer requests
 *   carry it, so fewer places (logs, proxies, bugs) can leak it.
 * - Secure: sent only over HTTPS. Off in development only, because the local stack is plain
 *   HTTP and the browser would otherwise drop the cookie.
 * - Expires: the same moment the database row expires, so the browser forgets it on time.
 *
 * Why the cookie works between the dashboard (127.0.0.1:3001) and the API (127.0.0.1:3000):
 * "same site" ignores the port, so SameSite=Strict still allows it. The two are different
 * ORIGINS, though, which is why the browser also needs CORS to allow credentials (2c-2).
 */
import { parseCookie } from 'cookie';
import type { CookieOptions, Request, Response } from 'express';
import type { AppConfig } from '../../config/config.schema.js';
import type { IssuedRefreshToken } from './refresh-tokens.js';

export const REFRESH_COOKIE_NAME = 'notifyx_refresh';
export const REFRESH_COOKIE_PATH = '/console/auth';

function cookieOptions(config: AppConfig): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'strict',
    path: REFRESH_COOKIE_PATH,
    secure: config.nodeEnv !== 'development',
  };
}

export function setRefreshCookie(
  response: Response,
  refreshToken: IssuedRefreshToken,
  config: AppConfig,
): void {
  response.cookie(REFRESH_COOKIE_NAME, refreshToken.token, {
    ...cookieOptions(config),
    expires: refreshToken.expiresAt,
  });
}

/**
 * Tells the browser to delete the cookie (an expiry in the past). Path and flags must match the
 * ones it was set with, or the browser treats it as a different cookie and keeps the old one.
 */
export function clearRefreshCookie(response: Response, config: AppConfig): void {
  response.clearCookie(REFRESH_COOKIE_NAME, cookieOptions(config));
}

/** The refresh token from the request's Cookie header, if there is one. */
export function readRefreshCookie(request: Request): string | undefined {
  const header = request.headers.cookie;
  return header === undefined ? undefined : parseCookie(header)[REFRESH_COOKIE_NAME];
}
