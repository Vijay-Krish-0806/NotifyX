/**
 * The console's account calls: sign up, log in, log out, "who am I".
 *
 * Every response is validated with zod before use (same reason as health.ts: JSON from the
 * network is untrusted until checked). A non-success answer becomes an ApiError carrying the
 * status and any field issues, so forms can explain exactly what went wrong.
 */
import { z } from 'zod';
import { API_BASE_URL } from '@/lib/env';
import { ApiError } from './api-error';
import { apiFetch, endSession, parseTokenResponse, startSession } from './session';

export interface SignUpInput {
  readonly organizationName: string;
  readonly email: string;
  readonly password: string;
}

const meSchema = z.object({
  organizationId: z.string(),
  memberId: z.string(),
  email: z.string(),
  organizationName: z.string(),
});
export type Me = z.infer<typeof meSchema>;

/** POST /console/auth/register: creates the organization and its first member. */
export async function signUp(input: SignUpInput): Promise<void> {
  const response = await postAuth('register', input);
  if (!response.ok) throw await ApiError.from(response);
}

/** POST /console/auth/login: on success the session starts (token in memory, cookie set). */
export async function logIn(email: string, password: string): Promise<void> {
  const response = await postAuth('login', { email, password });
  if (!response.ok) throw await ApiError.from(response);
  startSession(parseTokenResponse(await response.json()));
}

/**
 * POST /console/auth/logout: the API revokes this login's refresh tokens and deletes the
 * cookie. The local token is forgotten even if the call fails (offline): the member asked to
 * be signed out of THIS browser, and that must happen regardless.
 */
export async function logOut(): Promise<void> {
  try {
    await postAuth('logout');
  } finally {
    endSession();
  }
}

/** GET /console/me: the signed-in member, or undefined if there is no session. */
export async function fetchMe(signal?: AbortSignal): Promise<Me | undefined> {
  const response = await apiFetch('/console/me', { signal });
  if (response.status === 401) return undefined;
  if (!response.ok) throw await ApiError.from(response);
  return meSchema.parse(await response.json());
}

/**
 * The auth endpoints are called with credentials: 'include' so the browser stores the refresh
 * cookie they set (login) or sends the one they read (logout). The browser adds the Origin
 * header the API's CSRF check requires; page code cannot set or fake it.
 */
function postAuth(path: string, body?: object): Promise<Response> {
  return fetch(`${API_BASE_URL}/console/auth/${path}`, {
    method: 'POST',
    credentials: 'include',
    cache: 'no-store',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
