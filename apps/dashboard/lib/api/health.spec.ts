/**
 * The fetch layer: which HTTP answers count as data, which as errors, and that malformed
 * bodies never reach the UI. `fetch` is replaced with a stub per test.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchLiveness, fetchReadiness, UnexpectedResponseError } from './health';

function stubFetch(status: number, body: unknown): ReturnType<typeof vi.fn> {
  const fetchStub = vi.fn(() =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    ),
  );
  vi.stubGlobal('fetch', fetchStub);
  return fetchStub;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const READY_BODY = {
  status: 'ok',
  details: { postgres: { status: 'up' }, redis: { status: 'up' }, kafka: { status: 'up' } },
};

describe('fetchReadiness', () => {
  it('calls the configured API URL and returns the parsed body on 200', async () => {
    const fetchStub = stubFetch(200, READY_BODY);

    const readiness = await fetchReadiness();

    expect(fetchStub).toHaveBeenCalledWith('http://api.test/health/ready', expect.anything());
    expect(readiness).toEqual(READY_BODY);
  });

  it('treats 503 as data: a critical dependency is down, which the page must show', async () => {
    stubFetch(503, {
      status: 'error',
      details: { postgres: { status: 'up' }, redis: { status: 'down', message: 'unreachable' } },
    });

    const readiness = await fetchReadiness();

    expect(readiness.status).toBe('error');
    expect(readiness.details.redis).toEqual({ status: 'down', message: 'unreachable' });
  });

  it('accepts a shutting_down answer without details', async () => {
    stubFetch(503, { status: 'shutting_down' });

    await expect(fetchReadiness()).resolves.toEqual({ status: 'shutting_down', details: {} });
  });

  it('rejects any other status code', async () => {
    stubFetch(500, { detail: 'Internal server error', code: 'internal_error' });

    await expect(fetchReadiness()).rejects.toBeInstanceOf(UnexpectedResponseError);
  });

  it('rejects a body that does not match the expected shape', async () => {
    stubFetch(200, { status: 'fine', details: {} });

    await expect(fetchReadiness()).rejects.toBeInstanceOf(UnexpectedResponseError);
  });

  it('lets a network failure through as an error (API unreachable)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
    );

    await expect(fetchReadiness()).rejects.toThrow('Failed to fetch');
  });
});

describe('fetchLiveness', () => {
  it('returns the body on 200', async () => {
    stubFetch(200, { status: 'ok' });

    await expect(fetchLiveness()).resolves.toEqual({ status: 'ok' });
  });

  it('rejects anything but 200', async () => {
    stubFetch(503, { status: 'error' });

    await expect(fetchLiveness()).rejects.toBeInstanceOf(UnexpectedResponseError);
  });
});
