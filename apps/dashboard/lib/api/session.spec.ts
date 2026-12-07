/**
 * The session's fetch layer against a stubbed fetch: which token each call carries, when a
 * refresh happens, and above all that two refreshes never run at once (the API would treat
 * the second as a stolen token and sign the member out).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch, endSession, onSignedOut, refreshSession, startSession } from './session';

const REFRESH_URL = 'http://api.test/console/auth/refresh';
const ME_URL = 'http://api.test/console/me';

const tokens = (accessToken: string) => ({
  accessToken,
  tokenType: 'Bearer' as const,
  expiresIn: 900,
});
const json = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** What fetch was asked: the URL, and the Authorization header if any. */
function callsTo(fetchStub: ReturnType<typeof vi.fn>, url: string): (string | null)[] {
  return fetchStub.mock.calls
    .filter(([calledUrl]) => calledUrl === url)
    .map(([, init]) =>
      new Headers((init as RequestInit | undefined)?.headers).get('Authorization'),
    );
}

/**
 * A fake API: /console/me accepts only `validToken`; refresh hands out `nextToken` (or
 * refuses), each answer after a tick so concurrent calls really overlap.
 */
function fakeApi(options: { validToken: string; nextToken?: string }) {
  const stub = vi.fn(async (url: string, init?: RequestInit) => {
    await new Promise((resolve) => setTimeout(resolve, 1));
    if (url === REFRESH_URL) {
      return options.nextToken === undefined ? json(401) : json(200, tokens(options.nextToken));
    }
    const authorization = new Headers(init?.headers).get('Authorization');
    return authorization === `Bearer ${options.validToken}` ? json(200, { ok: true }) : json(401);
  });
  vi.stubGlobal('fetch', stub);
  return stub;
}

beforeEach(() => {
  endSession();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('apiFetch', () => {
  it('sends the access token from memory as a Bearer header', async () => {
    const api = fakeApi({ validToken: 'T1' });
    startSession(tokens('T1'));

    const response = await apiFetch('/console/me');

    expect(response.status).toBe(200);
    expect(callsTo(api, ME_URL)).toEqual(['Bearer T1']);
  });

  it('on a 401, refreshes once and retries with the new token', async () => {
    const api = fakeApi({ validToken: 'T2', nextToken: 'T2' });
    startSession(tokens('T1-expired'));

    const response = await apiFetch('/console/me');

    expect(response.status).toBe(200);
    expect(callsTo(api, ME_URL)).toEqual(['Bearer T1-expired', 'Bearer T2']);
  });

  it('sends the refresh with the cookie (credentials: include), never with a token', async () => {
    const api = fakeApi({ validToken: 'T2', nextToken: 'T2' });

    await refreshSession();

    const [, init] = api.mock.calls.find(([url]) => url === REFRESH_URL) ?? [];
    expect(init).toMatchObject({ method: 'POST', credentials: 'include' });
    expect(callsTo(api, REFRESH_URL)).toEqual([null]);
  });

  it('runs ONE refresh for many requests that hit a 401 together', async () => {
    const api = fakeApi({ validToken: 'T2', nextToken: 'T2' });
    startSession(tokens('T1-expired'));

    const responses = await Promise.all([
      apiFetch('/console/me'),
      apiFetch('/console/me'),
      apiFetch('/console/me'),
    ]);

    expect(responses.map((response) => response.status)).toEqual([200, 200, 200]);
    expect(callsTo(api, REFRESH_URL)).toHaveLength(1);
  });

  it('does not refresh again for a 401 about a token that was replaced meanwhile', async () => {
    // The first call goes out with T1; while it is in flight, another refresh installs T2.
    const api = vi.fn((url: string, init?: RequestInit) => {
      const authorization = new Headers(init?.headers).get('Authorization');
      if (authorization === 'Bearer T1') {
        startSession(tokens('T2'));
        return Promise.resolve(json(401));
      }
      return Promise.resolve(
        url === ME_URL && authorization === 'Bearer T2' ? json(200) : json(401),
      );
    });
    vi.stubGlobal('fetch', api);
    startSession(tokens('T1'));

    const response = await apiFetch('/console/me');

    expect(response.status).toBe(200);
    expect(callsTo(api, REFRESH_URL)).toHaveLength(0);
  });

  it('reports the session over when the refresh is refused', async () => {
    fakeApi({ validToken: 'never' });
    startSession(tokens('T1-expired'));
    const signedOut = vi.fn();
    const stopListening = onSignedOut(signedOut);

    const response = await apiFetch('/console/me');

    expect(response.status).toBe(401);
    expect(signedOut).toHaveBeenCalledTimes(1);
    stopListening();
  });
});

describe('refreshSession', () => {
  it('holds a lock shared by every tab while refreshing, when the browser has Web Locks', async () => {
    fakeApi({ validToken: 'T2', nextToken: 'T2' });
    const request = vi.fn((_name: string, work: () => Promise<unknown>) => work());
    vi.stubGlobal('navigator', { locks: { request } });

    await refreshSession();

    expect(request).toHaveBeenCalledWith('notifyx-session-refresh', expect.any(Function));
  });

  it('answers false, and forgets the token, when there is no valid cookie', async () => {
    fakeApi({ validToken: 'never' });

    await expect(refreshSession()).resolves.toBe(false);
  });
});
