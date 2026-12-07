/**
 * The API keys page against a small fake API that keeps state: what the list shows, that a new
 * key is shown once and then forgotten, and that revoking asks first and trusts only the API.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiKey } from '@/lib/api/api-keys';
import { startSession } from '@/lib/api/session';
import ApiKeysPage from '@/app/(console)/api-keys/page';

const NEW_KEY = `nx_live_NewKeyPrefix_${'s'.repeat(49)}`;
const json = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function storedKey(overrides: Partial<ApiKey>): ApiKey {
  return {
    id: 'key-1',
    name: 'Production server',
    keyPrefix: 'nx_live_ProdPrefix01',
    createdAt: '2026-12-01T09:00:00.000Z',
    lastUsedAt: null,
    revokedAt: null,
    ...overrides,
  };
}

/** A fake /console/api-keys that remembers creates and revokes; records every request. */
function fakeApi(initial: ApiKey[], options: { failRevoke?: boolean } = {}) {
  const keys = [...initial];
  const requests: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const path = url.replace('http://api.test', '');
      requests.push(`${method} ${path}`);
      if (method === 'GET' && path === '/console/api-keys') {
        return Promise.resolve(json(200, { items: keys }));
      }
      if (method === 'POST' && path === '/console/api-keys') {
        const body = typeof init?.body === 'string' ? init.body : '{}';
        const { name } = JSON.parse(body) as { name: string };
        const created = storedKey({
          id: 'key-new',
          name,
          keyPrefix: 'nx_live_NewKeyPrefix',
          createdAt: '2026-12-07T10:00:00.000Z',
        });
        keys.unshift(created);
        return Promise.resolve(json(201, { ...created, key: NEW_KEY }));
      }
      if (method === 'DELETE' && path.startsWith('/console/api-keys/')) {
        if (options.failRevoke === true)
          return Promise.resolve(json(500, { detail: 'Boom', code: 'internal_error' }));
        const target = keys.find((key) => key.id === path.split('/').pop());
        if (target === undefined) return Promise.resolve(json(404));
        keys[keys.indexOf(target)] = { ...target, revokedAt: '2026-12-07T11:00:00.000Z' };
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      return Promise.resolve(json(500));
    }),
  );
  return requests;
}

function renderPage(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  render(
    <QueryClientProvider client={client}>
      <ApiKeysPage />
    </QueryClientProvider>,
  );
  return client;
}

beforeEach(() => {
  startSession({ accessToken: 'T1', tokenType: 'Bearer', expiresIn: 900 });
});

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'clipboard');
});

describe('API keys list', () => {
  it('shows each key by name and prefix only, with "Never" for an unused key', async () => {
    fakeApi([storedKey({})]);
    renderPage();

    const row = (await screen.findByText('Production server')).closest('tr');
    if (row === null) throw new Error('No row');
    expect(within(row).getByText('nx_live_ProdPrefix01…')).toBeInTheDocument();
    expect(within(row).getByText('Never')).toBeInTheDocument();
  });

  it('marks a revoked key and offers no Revoke button for it', async () => {
    fakeApi([storedKey({ revokedAt: '2026-12-02T09:00:00.000Z' })]);
    renderPage();

    expect(await screen.findByText('Revoked')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /revoke/i })).not.toBeInTheDocument();
  });

  it('says so when there are no keys yet', async () => {
    fakeApi([]);
    renderPage();

    expect(await screen.findByText(/No API keys yet/)).toBeInTheDocument();
  });
});

describe('creating a key', () => {
  async function createKey(name: string): Promise<void> {
    fireEvent.change(screen.getByLabelText('New key name'), { target: { value: name } });
    fireEvent.click(screen.getByRole('button', { name: 'Create key' }));
    await screen.findByRole('dialog');
  }

  it('asks for a name before calling the API', async () => {
    const requests = fakeApi([]);
    renderPage();
    await screen.findByText(/No API keys yet/);

    fireEvent.click(screen.getByRole('button', { name: 'Create key' }));

    expect(screen.getByText(/Give the key a name/)).toBeInTheDocument();
    expect(requests).not.toContain('POST /console/api-keys');
  });

  it('shows the new key once, then forgets it: not on the page, not in any cache', async () => {
    const requests = fakeApi([]);
    const client = renderPage();
    await screen.findByText(/No API keys yet/);

    await createKey('Staging');

    expect(screen.getByLabelText('New API key')).toHaveValue(NEW_KEY);
    fireEvent.click(screen.getByRole('button', { name: 'I have stored the key' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    // The list was refetched from the API (which never returns the key), not patched.
    expect(requests.filter((request) => request === 'GET /console/api-keys')).toHaveLength(2);
    expect(await screen.findByText('nx_live_NewKeyPrefix…')).toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain(NEW_KEY);
    const cached = JSON.stringify([
      client
        .getQueryCache()
        .getAll()
        .map((query) => query.state.data),
      client
        .getMutationCache()
        .getAll()
        .map((mutation) => mutation.state.data),
    ]);
    expect(cached).not.toContain(NEW_KEY);
  });

  it('copies the key to the clipboard', async () => {
    fakeApi([]);
    const writeText = vi.fn(() => Promise.resolve());
    // jsdom has no clipboard. Added to the real navigator (a copy would lose its getters, which
    // React and Base UI read) and removed again in afterEach.
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderPage();
    await screen.findByText(/No API keys yet/);

    await createKey('Staging');
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));

    expect(await screen.findByText('Copied to the clipboard.')).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith(NEW_KEY);
  });
});

describe('revoking a key', () => {
  it('asks first, naming the key; Cancel revokes nothing', async () => {
    const requests = fakeApi([storedKey({})]);
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Revoke Production server' }));
    expect(await screen.findByText('Revoke “Production server”?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(requests.some((request) => request.startsWith('DELETE'))).toBe(false);
  });

  it('revokes on confirm and shows the state the API reports', async () => {
    const requests = fakeApi([storedKey({})]);
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Revoke Production server' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke key' }));

    expect(await screen.findByText('Revoked')).toBeInTheDocument();
    expect(requests).toContain('DELETE /console/api-keys/key-1');
  });

  it('keeps the dialog open with the reason when the API refuses', async () => {
    fakeApi([storedKey({})], { failRevoke: true });
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Revoke Production server' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke key' }));

    expect(await screen.findByText('Boom')).toBeInTheDocument();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(screen.queryByText('Revoked')).not.toBeInTheDocument();
  });
});
