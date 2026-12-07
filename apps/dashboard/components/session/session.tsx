'use client';

/**
 * React's view of the console session.
 *
 * "Who is signed in" is server data like any other, so it lives in TanStack Query under one
 * key (SESSION_KEY): Me when signed in, null when not. Query gives us, for free, one load
 * shared by every component that asks, loading and error states, and no duplicate request when
 * React's development mode mounts components twice.
 *
 * Loading the session on a fresh page: memory holds no access token after a reload, so first
 * trade the refresh cookie for one (refreshSession), then ask GET /console/me.
 *
 * IMPORTANT: everything here is user experience, not security. The dashboard's own server
 * cannot check the session (the refresh cookie belongs to the API's origin), and a person can
 * edit any JavaScript in their own browser. What protects the data is the API answering 401 to
 * every request without a valid token. RequireSession only avoids showing an empty, broken page
 * to someone who is not signed in.
 */
import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, type ReactNode, useContext, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { fetchMe, logOut, type Me } from '@/lib/api/console-auth';
import { hasAccessToken, onSignedOut, refreshSession } from '@/lib/api/session';

const SESSION_KEY = ['session'] as const;

async function loadSession(signal: AbortSignal): Promise<Me | null> {
  if (!hasAccessToken() && !(await refreshSession())) return null;
  return (await fetchMe(signal)) ?? null;
}

function useSessionQuery() {
  return useQuery({
    queryKey: SESSION_KEY,
    queryFn: ({ signal }) => loadSession(signal),
    // A failed refresh is an answer ("signed out"), not a glitch to retry; and the session
    // changes only through login and logout, which update this cache themselves.
    retry: false,
    staleTime: Infinity,
  });
}

/**
 * Forgets everything the previous member saw. Without clear(), the next person to sign in on
 * this browser could briefly see the last member's cached API keys or notifications.
 */
function resetTo(queryClient: QueryClient, me: Me | null): void {
  queryClient.clear();
  queryClient.setQueryData(SESSION_KEY, me);
}

/**
 * Listens for "the session is over" from the fetch layer (a refresh was refused mid-use, for
 * example after logout in another tab) and resets the cache, which sends RequireSession's page
 * to the login screen. Mounted once, in Providers.
 */
export function SessionEvents(): null {
  const queryClient = useQueryClient();
  useEffect(
    () =>
      onSignedOut(() => {
        resetTo(queryClient, null);
      }),
    [queryClient],
  );
  return null;
}

export interface SessionActions {
  /** Call after logIn() succeeded: loads the profile, then goes to `next`. */
  readonly signedIn: (next: string) => Promise<void>;
  /** Ends the session on the API and in this browser, then goes to the login page. */
  readonly signOut: () => Promise<void>;
}

/** Login and logout, as seen by React: update the session in the cache, then navigate. */
export function useSessionActions(): SessionActions {
  const queryClient = useQueryClient();
  const router = useRouter();
  return {
    signedIn: async (next) => {
      resetTo(queryClient, (await fetchMe()) ?? null);
      router.replace(next);
    },
    signOut: async () => {
      // Signed out locally even if the API call fails (offline): see logOut().
      await logOut().catch(() => undefined);
      resetTo(queryClient, null);
      router.replace('/login');
    },
  };
}

const MeContext = createContext<Me | undefined>(undefined);

/** The signed-in member. Only usable inside RequireSession, where one is guaranteed. */
export function useMe(): Me {
  const me = useContext(MeContext);
  if (me === undefined) throw new Error('useMe() used outside <RequireSession>');
  return me;
}

/** Shows its children only to a signed-in member; sends anyone else to the login page. */
export function RequireSession({ children }: { readonly children: ReactNode }): ReactNode {
  const session = useSessionQuery();
  const router = useRouter();
  const pathname = usePathname();
  const signedOut = session.data === null;

  useEffect(() => {
    // `next` brings the member back here after logging in.
    if (signedOut) router.replace(`/login?next=${encodeURIComponent(pathname)}`);
  }, [signedOut, router, pathname]);

  if (session.isPending || session.data === null) return <PageSkeleton />;
  if (session.isError) {
    return (
      <div role="alert" className="flex min-h-screen flex-col items-center justify-center gap-3">
        <p className="text-sm">Could not reach NotifyX to check your session.</p>
        <Button variant="outline" onClick={() => void session.refetch()}>
          Try again
        </Button>
      </div>
    );
  }
  return <MeContext.Provider value={session.data}>{children}</MeContext.Provider>;
}

/**
 * For the login and sign-up pages: a member who is already signed in goes straight to `next`
 * instead of seeing a login form.
 */
export function RedirectIfSignedIn({
  next,
  children,
}: {
  readonly next: string;
  readonly children: ReactNode;
}): ReactNode {
  const session = useSessionQuery();
  const router = useRouter();
  const signedIn = session.data !== undefined && session.data !== null;

  useEffect(() => {
    if (signedIn) router.replace(next);
  }, [signedIn, router, next]);

  // On an error (API unreachable) show the form anyway: logging in will report the problem.
  if (session.isPending || signedIn) return <PageSkeleton />;
  return children;
}

function PageSkeleton(): ReactNode {
  return (
    <div aria-busy="true" aria-label="Loading" className="flex min-h-screen flex-col gap-3 p-8">
      <Skeleton className="h-6 w-40" />
      <Skeleton className="h-4 w-72" />
    </div>
  );
}
