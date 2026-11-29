'use client';

/**
 * A sidebar link that highlights itself on its own page. Client component because it reads the
 * current URL with usePathname(), which only exists in the browser's router.
 */
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

interface NavLinkProps {
  readonly href: string;
  readonly icon: ReactNode;
  readonly children: ReactNode;
}

export function NavLink({ href, icon, children }: NavLinkProps): ReactNode {
  const isActive = usePathname() === href;
  return (
    <Link
      href={href}
      // Screen readers announce the current page; the visual highlight alone would not.
      aria-current={isActive ? 'page' : undefined}
      className={cn(
        'flex items-center gap-2 rounded-md px-2 py-1.5 text-sm',
        isActive
          ? 'bg-sidebar-accent text-sidebar-accent-foreground font-medium'
          : 'text-muted-foreground hover:bg-sidebar-accent/60',
      )}
    >
      {icon}
      {children}
    </Link>
  );
}
