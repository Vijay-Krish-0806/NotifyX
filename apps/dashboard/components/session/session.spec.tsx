/**
 * The session gate: what a fresh page load does with and without a valid refresh cookie, and
 * what Sign out does to the cache.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountMenu } from '@/components/account-menu';
import { endSession } from '@/lib/api/session';
import { RequireSession } from './session';

const replace = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace }),
  usePathname: () => '/status',
}));

const ME = {
  organizationId: 'org-1',
  memberId: 'member-1',
  email: 'wile@acme.example',
  organizationName: 'Acme',
};
const json = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function stubApi(answers: Record<string, Response>): string[] {
  const paths: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      const path = url.replace('http://api.test', '');
      paths.push(path);
      return Promise.resolve(answers[path]?.clone() ?? json(500));
    }),
  );
  return paths;
}

function renderGate(client: QueryClient, children: ReactNode) {
  return render(
    <QueryClientProvider client={client}>
      <RequireSession>{children}</RequireSession>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  endSession();
  replace.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('RequireSession', () => {
  it('sends a visitor without a session to login, remembering the page', async () => {
    stubApi({ '/console/auth/refresh': json(401) });

    renderGate(new QueryClient(), <p>Secret console</p>);

    await waitFor(() => {
      expect(replace).toHaveBeenCalledWith('/login?next=%2Fstatus');
    });
    expect(screen.queryByText('Secret console')).not.toBeInTheDocument();
  });

  it('restores the session from the refresh cookie on a fresh page load', async () => {
    const paths = stubApi({
      '/console/auth/refresh': json(200, {
        accessToken: 'T1',
        tokenType: 'Bearer',
        expiresIn: 900,
      }),
      '/console/me': json(200, ME),
    });

    renderGate(new QueryClient(), <AccountMenu />);

    expect(await screen.findByText('wile@acme.example')).toBeInTheDocument();
    expect(screen.getByText('Acme')).toBeInTheDocument();
    expect(paths).toEqual(['/console/auth/refresh', '/console/me']);
  });

  it('on Sign out, ends the session on the API, empties the cache and goes to login', async () => {
    const paths = stubApi({
      '/console/auth/refresh': json(200, {
        accessToken: 'T1',
        tokenType: 'Bearer',
        expiresIn: 900,
      }),
      '/console/me': json(200, ME),
      '/console/auth/logout': new Response(null, { status: 204 }),
    });
    const client = new QueryClient();
    // Something a page cached while signed in: it must not survive into the next session.
    client.setQueryData(['api-keys'], ['a cached key']);
    renderGate(client, <AccountMenu />);

    fireEvent.click(await screen.findByRole('button', { name: /sign out/i }));

    await waitFor(() => {
      expect(replace).toHaveBeenCalledWith('/login');
    });
    expect(paths).toContain('/console/auth/logout');
    expect(client.getQueryData(['api-keys'])).toBeUndefined();
  });
});
