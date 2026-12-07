/**
 * Login and sign-up: a centered card with no sidebar, since there is nothing to navigate to
 * before signing in. Another route group: "(auth)" does not appear in the URL.
 */
import type { ReactNode } from 'react';

export default function AuthLayout({ children }: { children: ReactNode }): ReactNode {
  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-12">
      <div className="flex w-full max-w-sm flex-col gap-6">
        <p className="text-center text-lg font-semibold tracking-tight">NotifyX</p>
        {children}
      </div>
    </main>
  );
}
