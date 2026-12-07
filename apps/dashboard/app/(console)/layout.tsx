/**
 * Every console page (everything except login and sign-up) renders inside this layout: the
 * session gate first, then the sidebar shell. A route group folder, "(console)", groups pages
 * under one layout WITHOUT adding to the URL: app/(console)/status/page.tsx is still /status.
 */
import type { ReactNode } from 'react';
import { AppShell } from '@/components/app-shell';
import { RequireSession } from '@/components/session/session';

export default function ConsoleLayout({ children }: { children: ReactNode }): ReactNode {
  return (
    <RequireSession>
      <AppShell>{children}</AppShell>
    </RequireSession>
  );
}
