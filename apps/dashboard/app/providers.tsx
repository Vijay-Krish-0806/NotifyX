'use client';

/**
 * TanStack Query: the dashboard's data-fetching layer.
 *
 * It keeps a cache of server data keyed by "query key", and handles what every page would
 * otherwise rewrite by hand: loading and error states, refetching on an interval, deduplicating
 * identical requests, aborting stale ones, and showing the last good data while refreshing.
 *
 * 'use client': this file runs in the browser. QueryClientProvider uses React context, and
 * context only exists in client components; server components render once on the server and
 * hold no state.
 *
 * One QueryClient per browser tab, kept in a module variable (the pattern from TanStack's
 * App Router guide). On the server a new client is made for every request, so two users'
 * requests can never share cached data.
 */
import { environmentManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { SessionEvents } from '@/components/session/session';

// How long fetched data counts as fresh. Pages that need live data (the status page) set their
// own refresh interval; this default avoids refetching everything on every re-render or focus.
const DEFAULT_STALE_TIME_MS = 60_000;

function makeQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { staleTime: DEFAULT_STALE_TIME_MS } } });
}

let browserQueryClient: QueryClient | undefined;

function getQueryClient(): QueryClient {
  if (environmentManager.isServer()) return makeQueryClient();
  // Reuse one client in the browser: making a new one on every render would throw the cache away.
  browserQueryClient ??= makeQueryClient();
  return browserQueryClient;
}

export function Providers({ children }: { children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={getQueryClient()}>
      <SessionEvents />
      {children}
    </QueryClientProvider>
  );
}
