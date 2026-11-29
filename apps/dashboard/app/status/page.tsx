'use client';

/**
 * /status: fetches liveness and readiness, refreshes them every few seconds, and hands the
 * results to StatusView. A client component because it polls from the browser: the status
 * must keep changing while the page is open (stop Redis and watch it turn red).
 */
import { type UseQueryResult, useQuery } from '@tanstack/react-query';
import { type Probe, StatusView } from '@/components/status/status-view';
import { fetchLiveness, fetchReadiness } from '@/lib/api/health';

// Often enough to notice a change quickly, rare enough not to flood the API with probes.
const STATUS_REFRESH_MS = 5_000;

export default function StatusPage(): React.ReactNode {
  const liveness = useQuery({
    queryKey: ['health', 'live'],
    // TanStack Query passes an AbortSignal so it can cancel a request nobody needs any more.
    queryFn: ({ signal }) => fetchLiveness(signal),
    refetchInterval: STATUS_REFRESH_MS,
    // Status data must reflect now: no retries that would hide an outage behind a spinner,
    // and no "fresh for 60s" caching.
    retry: false,
    staleTime: 0,
  });
  const readiness = useQuery({
    queryKey: ['health', 'ready'],
    queryFn: ({ signal }) => fetchReadiness(signal),
    refetchInterval: STATUS_REFRESH_MS,
    retry: false,
    staleTime: 0,
  });

  return (
    <section className="flex flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">System status</h1>
        <p className="text-muted-foreground text-sm">
          Refreshes every {STATUS_REFRESH_MS / 1000} seconds.
        </p>
      </header>
      <StatusView liveness={toProbe(liveness)} readiness={toProbe(readiness)} />
    </section>
  );
}

/** Reduces TanStack Query's result to the three states the view understands. */
function toProbe<TData>(query: UseQueryResult<TData>): Probe<TData> {
  if (query.isPending) return { state: 'loading' };
  if (query.isError) return { state: 'error' };
  return { state: 'success', data: query.data, checkedAt: new Date(query.dataUpdatedAt) };
}
