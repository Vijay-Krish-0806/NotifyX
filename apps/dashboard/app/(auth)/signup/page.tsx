/** /signup: create an organization and its first member. */
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { SignUpForm } from '@/components/auth/signup-form';
import { RedirectIfSignedIn } from '@/components/session/session';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

export const metadata: Metadata = { title: 'Create an account · NotifyX' };

export default function SignUpPage(): ReactNode {
  return (
    <RedirectIfSignedIn next="/">
      <Card>
        <CardHeader>
          <CardTitle>Create your account</CardTitle>
          <CardDescription>
            One account per organization; you can add API keys next.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <SignUpForm />
        </CardContent>
      </Card>
    </RedirectIfSignedIn>
  );
}
