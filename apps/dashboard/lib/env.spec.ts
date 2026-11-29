/**
 * lib/env.ts reads NEXT_PUBLIC_API_URL once, when it is first imported. Each test sets the
 * variable, clears Vitest's module cache, and imports the module fresh.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

async function importEnvWith(apiUrl: string | undefined): Promise<typeof import('./env')> {
  vi.stubEnv('NEXT_PUBLIC_API_URL', apiUrl);
  vi.resetModules();
  return import('./env');
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('API_BASE_URL', () => {
  it('uses the configured URL', async () => {
    const { API_BASE_URL } = await importEnvWith('http://127.0.0.1:3000');

    expect(API_BASE_URL).toBe('http://127.0.0.1:3000');
  });

  it('drops a trailing slash, so paths join without "//"', async () => {
    const { API_BASE_URL } = await importEnvWith('http://127.0.0.1:3000/');

    expect(API_BASE_URL).toBe('http://127.0.0.1:3000');
  });

  it.each([undefined, '', '127.0.0.1:3000', 'ftp://127.0.0.1'])(
    'fails fast with a clear message for %j',
    async (apiUrl) => {
      await expect(importEnvWith(apiUrl)).rejects.toThrow(/NEXT_PUBLIC_API_URL/);
    },
  );
});
