'use client';

/**
 * Bottom of the sidebar: who is signed in, for which organization, and the way out.
 * A client component: it reads the session (useMe) and handles a click.
 */
import { LogOut } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useMe, useSessionActions } from '@/components/session/session';
import { Button } from '@/components/ui/button';

export function AccountMenu(): ReactNode {
  const me = useMe();
  const { signOut } = useSessionActions();
  const [signingOut, setSigningOut] = useState(false);

  return (
    <div className="flex flex-col gap-2 border-t px-5 py-4">
      <div className="min-w-0 text-sm">
        <p className="truncate font-medium">{me.organizationName}</p>
        <p className="text-muted-foreground truncate">{me.email}</p>
      </div>
      <Button
        variant="outline"
        size="sm"
        disabled={signingOut}
        onClick={() => {
          setSigningOut(true);
          void signOut();
        }}
      >
        <LogOut />
        {signingOut ? 'Signing out…' : 'Sign out'}
      </Button>
    </div>
  );
}
