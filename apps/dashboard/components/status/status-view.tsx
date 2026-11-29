/**
 * The status page's UI, kept separate from data fetching on purpose: it takes plain values
 * and renders them, with no hooks and no network. That makes every state (loading, ok,
 * degraded, error, unreachable) trivial to test and to look at, without starting the API.
 * The page (app/status/page.tsx) fetches the data and passes it in.
 */
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import type { DependencyStatus, Readiness, ReadinessStatus } from '@/lib/api/health';
import { cn } from '@/lib/utils';

/** The state of one request, reduced to what the UI needs. */
export type Probe<TData> =
  | { readonly state: 'loading' }
  | { readonly state: 'error' }
  | { readonly state: 'success'; readonly data: TData; readonly checkedAt: Date };

export interface StatusViewProps {
  readonly liveness: Probe<unknown>;
  readonly readiness: Probe<Readiness>;
}

// Readable names for the keys the API reports; unknown keys are shown as they come.
const DEPENDENCY_LABELS: Readonly<Record<string, string>> = {
  postgres: 'PostgreSQL',
  redis: 'Redis',
  kafka: 'Kafka',
};

// What each dependency is for, so the page explains the impact, not just the state.
const DEPENDENCY_ROLES: Readonly<Record<string, string>> = {
  postgres: 'Source of truth. Critical: the API cannot accept work without it.',
  redis: 'Rate limiting and idempotency. Critical.',
  kafka: 'Delivery pipeline. Not critical: work waits in the outbox and is delivered late.',
};

const OVERALL_COPY: Readonly<Record<ReadinessStatus, { title: string; detail: string }>> = {
  ok: { title: 'All systems operational', detail: 'The API is ready to accept work.' },
  degraded: {
    title: 'Degraded',
    detail: 'The API accepts work, but a non-critical dependency is down; delivery may be late.',
  },
  error: {
    title: 'Not ready',
    detail: 'A critical dependency is down. The API is out of rotation until it recovers.',
  },
  shutting_down: {
    title: 'Shutting down',
    detail: 'This API instance is draining before it stops.',
  },
};

const DEPENDENCY_BADGE: Readonly<Record<DependencyStatus, { label: string; className: string }>> = {
  up: { label: 'Up', className: 'border-emerald-600/30 text-emerald-700' },
  degraded: { label: 'Degraded', className: 'border-amber-600/30 text-amber-700' },
  down: { label: 'Down', className: 'border-destructive/30 text-destructive' },
};

export function StatusView({ liveness, readiness }: StatusViewProps): React.ReactNode {
  return (
    <div className="flex flex-col gap-6">
      <OverallCard liveness={liveness} readiness={readiness} />
      <DependenciesCard readiness={readiness} />
    </div>
  );
}

function OverallCard({ liveness, readiness }: StatusViewProps): React.ReactNode {
  if (liveness.state === 'loading' || readiness.state === 'loading') {
    return (
      <Card aria-busy="true">
        <CardHeader>
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-4 w-80" />
        </CardHeader>
      </Card>
    );
  }

  // Liveness failing means the request never got an answer from the process at all.
  if (liveness.state === 'error' || readiness.state === 'error') {
    return (
      <Card role="status" className="border-destructive/40">
        <CardHeader>
          <CardTitle className="text-destructive">API unreachable</CardTitle>
          <CardDescription>
            The dashboard could not get an answer from the API. It may be stopped, or the address in
            NEXT_PUBLIC_API_URL may be wrong. Retrying automatically.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const copy = OVERALL_COPY[readiness.data.status];
  return (
    <Card role="status">
      <CardHeader>
        <CardTitle
          className={cn(
            readiness.data.status === 'ok' && 'text-emerald-700',
            readiness.data.status === 'degraded' && 'text-amber-700',
            (readiness.data.status === 'error' || readiness.data.status === 'shutting_down') &&
              'text-destructive',
          )}
        >
          {copy.title}
        </CardTitle>
        <CardDescription>
          {copy.detail} Last checked {readiness.checkedAt.toLocaleTimeString()}.
        </CardDescription>
      </CardHeader>
    </Card>
  );
}

function DependenciesCard({ readiness }: Pick<StatusViewProps, 'readiness'>): React.ReactNode {
  if (readiness.state !== 'success') return null;

  const dependencies = Object.entries(readiness.data.details);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Dependencies</CardTitle>
        <CardDescription>As reported by the API&apos;s readiness check.</CardDescription>
      </CardHeader>
      <CardContent>
        {dependencies.length === 0 ? (
          <p className="text-muted-foreground text-sm">No dependency details were reported.</p>
        ) : (
          <ul className="divide-y">
            {dependencies.map(([key, dependency]) => {
              const badge = DEPENDENCY_BADGE[dependency.status];
              return (
                <li key={key} className="flex items-center justify-between gap-4 py-3">
                  <div>
                    <p className="font-medium">{DEPENDENCY_LABELS[key] ?? key}</p>
                    {DEPENDENCY_ROLES[key] !== undefined && (
                      <p className="text-muted-foreground text-sm">{DEPENDENCY_ROLES[key]}</p>
                    )}
                  </div>
                  <Badge variant="outline" className={badge.className}>
                    {badge.label}
                  </Badge>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
