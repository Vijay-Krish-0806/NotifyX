/**
 * The layout every page shares: a sidebar with navigation, and the page content beside it.
 *
 * A server component (no 'use client'): it has no state or effects, so it renders on the
 * server and sends plain HTML. Only the parts that need the browser are client components:
 * highlighting the active link (NavLink) and the signed-in member with Sign out (AccountMenu).
 * Rendered only inside RequireSession (app/(console)/layout.tsx), so a member always exists. Keeping client code small keeps the JavaScript the
 * browser downloads small.
 */
import { Activity, KeyRound } from 'lucide-react';
import type { ReactNode } from 'react';
import { AccountMenu } from '@/components/account-menu';
import { NavLink } from '@/components/nav-link';

// Each milestone adds its pages here (M3 API keys, M4 notifications, M8 templates, ...).
const NAVIGATION = [
  { href: '/api-keys', label: 'API keys', icon: <KeyRound size={16} /> },
  { href: '/status', label: 'System status', icon: <Activity size={16} /> },
];

export function AppShell({ children }: { children: ReactNode }): ReactNode {
  return (
    <div className="flex min-h-screen">
      <aside className="bg-sidebar text-sidebar-foreground flex w-60 shrink-0 flex-col border-r">
        <div className="px-5 py-4 text-lg font-semibold tracking-tight">NotifyX</div>
        <nav aria-label="Main" className="flex flex-1 flex-col gap-1 px-3">
          {NAVIGATION.map((item) => (
            <NavLink key={item.href} href={item.href} icon={item.icon}>
              {item.label}
            </NavLink>
          ))}
        </nav>
        <AccountMenu />
      </aside>
      <main className="flex-1 px-8 py-6">
        <div className="mx-auto max-w-4xl">{children}</div>
      </main>
    </div>
  );
}
