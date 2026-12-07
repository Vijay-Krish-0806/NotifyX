/**
 * /login. A server component: it reads `?next=` from the URL on the server, checks it (open
 * redirects, see safe-next-path.ts), and hands the result to the client-side form.
 */
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { LoginForm } from '@/components/auth/login-form';
import { RedirectIfSignedIn } from '@/components/session/session';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { safeNextPath } from '@/lib/safe-next-path';

export const metadata: Metadata = { title: 'Sign in · NotifyX' };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<ReactNode> {
  const { next } = await searchParams;
  const destination = safeNextPath(typeof next === 'string' ? next : undefined);
  return (
    <RedirectIfSignedIn next={destination}>
      <Card>
        <CardHeader>
          <CardTitle>Sign in</CardTitle>
          <CardDescription>Welcome back to the NotifyX console.</CardDescription>
        </CardHeader>
        <CardContent>
          <LoginForm next={destination} />
        </CardContent>
      </Card>
    </RedirectIfSignedIn>
  );
}
