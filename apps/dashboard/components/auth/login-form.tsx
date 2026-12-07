'use client';

/**
 * The login form. Checks only that both fields are filled (the password rules apply when a
 * password is CHOSEN; telling a login attempt "too short" would only reveal the policy), then
 * posts to the API and, on success, loads the session and goes to `next`.
 */
import { useMutation } from '@tanstack/react-query';
import Link from 'next/link';
import { type SubmitEvent, type ReactNode, useState } from 'react';
import { z } from 'zod';
import { FormField } from '@/components/forms/form-field';
import { useSessionActions } from '@/components/session/session';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/lib/api/api-error';
import { logIn } from '@/lib/api/console-auth';
import { describeFailure, type FieldErrors, fieldErrorsFromZod } from '@/lib/form-errors';

const loginSchema = z.object({
  email: z.string().trim().min(1, 'Enter your email'),
  password: z.string().min(1, 'Enter your password'),
});
type Field = keyof z.infer<typeof loginSchema>;

export function LoginForm({ next }: { readonly next: string }): ReactNode {
  const { signedIn } = useSessionActions();
  const [errors, setErrors] = useState<FieldErrors<Field>>({});
  const login = useMutation({
    mutationFn: async (values: z.infer<typeof loginSchema>) => {
      await logIn(values.email, values.password);
      await signedIn(next);
    },
  });

  function submit(event: SubmitEvent<HTMLFormElement>): void {
    // Without this the browser would do a full-page form POST to the dashboard's own URL.
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const parsed = loginSchema.safeParse({
      email: form.get('email'),
      password: form.get('password'),
    });
    if (!parsed.success) {
      setErrors(fieldErrorsFromZod(parsed.error));
      return;
    }
    setErrors({});
    login.mutate(parsed.data);
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <FormField
        id="email"
        name="email"
        label="Email"
        type="email"
        autoComplete="email"
        error={errors.email}
      />
      <FormField
        id="password"
        name="password"
        label="Password"
        type="password"
        // Lets password managers fill in the saved password.
        autoComplete="current-password"
        error={errors.password}
      />
      {login.isError ? (
        <p role="alert" className="text-destructive text-sm">
          {login.error instanceof ApiError && login.error.code === 'auth.invalid_credentials'
            ? 'Invalid email or password.'
            : describeFailure(login.error)}
        </p>
      ) : null}
      <Button type="submit" disabled={login.isPending}>
        {login.isPending ? 'Signing in…' : 'Sign in'}
      </Button>
      <p className="text-muted-foreground text-center text-sm">
        New to NotifyX?{' '}
        <Link href="/signup" className="text-foreground underline underline-offset-4">
          Create an account
        </Link>
      </p>
    </form>
  );
}
