/**
 * The console session in the browser: where the access token lives, how it is renewed, and the
 * one fetch function every signed-in call goes through.
 *
 * Where the two tokens live (the "token option A" decision):
 * - The ACCESS token (15 minutes) is in this module's memory: a plain variable. Not in
 *   localStorage, where any script injected into the page (XSS) could copy it and use it from
 *   anywhere for its whole lifetime. Memory is lost on every page load, which is fine:
 * - The REFRESH token (30 days) is an HttpOnly cookie that only the browser can see. On load,
 *   and whenever the API says 401, we ask POST /console/auth/refresh for a new access token.
 *   The browser attaches the cookie itself; this code never sees its value.
 *
 * Two refreshes must never run at once. The API rotates refresh tokens and treats a second use
 * of one token as theft (it signs the login out). Two places can collide:
 * - Inside one tab: several requests get a 401 at the same moment. They share ONE in-flight
 *   refresh promise (single-flight).
 * - Across tabs: two tabs load at the same moment and both send the same cookie. The Web Locks
 *   API (navigator.locks) gives a lock shared by every tab of this site in this browser: the
 *   second tab waits, and when its turn comes the browser sends the cookie as it is THEN,
 *   already rotated by the first tab.
 */
import { API_BASE_URL } from '@/lib/env';
import { z } from 'zod';

const HTTP_UNAUTHORIZED = 401;
const REFRESH_LOCK = 'notifyx-session-refresh';

const tokenResponseSchema = z.object({
  accessToken: z.string().min(1),
  tokenType: z.literal('Bearer'),
  expiresIn: z.number().int().positive(),
});
export type TokenResponse = z.infer<typeof tokenResponseSchema>;

let accessToken: string | undefined;
let inFlightRefresh: Promise<boolean> | undefined;
const signedOutListeners = new Set<() => void>();

/** After login (or a refresh): remember the new access token. */
export function startSession(tokens: TokenResponse): void {
  accessToken = tokens.accessToken;
}

/** Forget the access token (logout, or a refresh that failed). */
export function endSession(): void {
  accessToken = undefined;
}

export function hasAccessToken(): boolean {
  return accessToken !== undefined;
}

/** Validates a login or refresh answer; anything else is an error, not a token. */
export function parseTokenResponse(body: unknown): TokenResponse {
  return tokenResponseSchema.parse(body);
}

/**
 * Called when the session is found to be over (a refresh was refused). The session provider
 * listens, so any page can find out and send the member to the login page.
 */
export function onSignedOut(listener: () => void): () => void {
  signedOutListeners.add(listener);
  return () => {
    signedOutListeners.delete(listener);
  };
}

/**
 * Trades the refresh cookie for a new access token. Resolves true if the session continues,
 * false if it is over (no cookie, expired, revoked, reused). Never runs twice at once.
 */
export function refreshSession(): Promise<boolean> {
  inFlightRefresh ??= withRefreshLock(requestNewAccessToken).finally(() => {
    inFlightRefresh = undefined;
  });
  return inFlightRefresh;
}

/**
 * fetch() for signed-in calls: adds the access token, and on a 401 refreshes once and retries
 * once. Returns the final response; a 401 still standing after that means "signed out", and the
 * listeners have been told.
 *
 * Why retry only once: if a brand-new token is also refused, something other than expiry is
 * wrong, and looping would hammer the API.
 */
export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const sentWith = accessToken;
  const response = await send(path, init);
  if (response.status !== HTTP_UNAUTHORIZED) return response;

  // Another request refreshed while this one was in flight: its 401 is about the OLD token,
  // so retry with the new one instead of rotating the refresh token yet again.
  const renewedMeanwhile = accessToken !== undefined && accessToken !== sentWith;
  if (!renewedMeanwhile && !(await refreshSession())) {
    notifySignedOut();
    return response;
  }
  const retried = await send(path, init);
  if (retried.status === HTTP_UNAUTHORIZED) notifySignedOut();
  return retried;
}

function send(path: string, init: RequestInit): Promise<Response> {
  const headers = new Headers(init.headers);
  if (accessToken !== undefined) headers.set('Authorization', `Bearer ${accessToken}`);
  // no-store: answers to signed-in calls are one member's data; no cache should keep them.
  return fetch(`${API_BASE_URL}${path}`, { ...init, headers, cache: 'no-store' });
}

async function requestNewAccessToken(): Promise<boolean> {
  const response = await fetch(`${API_BASE_URL}/console/auth/refresh`, {
    method: 'POST',
    // Sends the HttpOnly refresh cookie (another origin: port 3000) and accepts its
    // replacement. Without it the browser leaves cookies out of cross-origin requests.
    credentials: 'include',
    cache: 'no-store',
  });
  if (!response.ok) {
    endSession();
    return false;
  }
  startSession(parseTokenResponse(await response.json()));
  return true;
}

/**
 * Runs `work` holding the cross-tab lock when the browser has Web Locks (every current
 * browser; not jsdom in tests), and directly otherwise: one tab alone cannot race itself here,
 * because refreshSession already shares one promise per tab.
 */
function withRefreshLock<T>(work: () => Promise<T>): Promise<T> {
  if (typeof navigator !== 'undefined' && 'locks' in navigator) {
    return navigator.locks.request(REFRESH_LOCK, work);
  }
  return work();
}

function notifySignedOut(): void {
  endSession();
  for (const listener of signedOutListeners) listener();
}
