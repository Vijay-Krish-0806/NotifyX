'use client';

/**
 * The sign-up form: creates the organization and its first member, then logs straight in, so
 * the new member lands in the console instead of being asked for the password they just typed.
 *
 * The rules repeat the API's (console-auth.schemas.ts) for instant feedback. The API still
 * checks everything: this copy is convenience, and the API's answer wins if they ever differ.
 */
import { useMutation } from '@tanstack/react-query';
import Link from 'next/link';
import { type SubmitEvent, type ReactNode, useState } from 'react';
import { z } from 'zod';
import { FormField } from '@/components/forms/form-field';
import { useSessionActions } from '@/components/session/session';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/lib/api/api-error';
import { logIn, signUp } from '@/lib/api/console-auth';
import {
  describeFailure,
  type FieldErrors,
  fieldErrorsFromApi,
  fieldErrorsFromZod,
} from '@/lib/form-errors';

const PASSWORD_MIN = 15;
const PASSWORD_MAX = 256;
// Characters as people see them (code points): an emoji counts once, as on the API.
const characterCount = (value: string): number => Array.from(value).length;

const signUpSchema = z.object({
  organizationName: z.string().trim().min(1, 'Enter your organization’s name').max(100),
  email: z.email('Enter a valid email address'),
  password: z
    .string()
    .refine((value) => characterCount(value) >= PASSWORD_MIN, {
      error: `Use at least ${String(PASSWORD_MIN)} characters`,
    })
    .refine((value) => characterCount(value) <= PASSWORD_MAX, {
      error: `Use at most ${String(PASSWORD_MAX)} characters`,
    }),
});
type Values = z.infer<typeof signUpSchema>;
type Field = keyof Values;
const FIELDS: readonly Field[] = ['organizationName', 'email', 'password'];

export function SignUpForm(): ReactNode {
  const { signedIn } = useSessionActions();
  const [errors, setErrors] = useState<FieldErrors<Field>>({});
  const signUpAndIn = useMutation({
    mutationFn: async (values: Values) => {
      await signUp(values);
      await logIn(values.email, values.password);
      await signedIn('/');
    },
    onError: (error) => {
      // Branch on the API's stable code, not on 409: another conflict added later must not be
      // shown as "email taken".
      if (error instanceof ApiError && error.code === 'account.email_already_registered') {
        setErrors({ email: 'An account with this email already exists. Sign in instead.' });
      } else {
        setErrors(fieldErrorsFromApi(error, FIELDS));
      }
    },
  });

  function submit(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const parsed = signUpSchema.safeParse({
      organizationName: form.get('organizationName'),
      email: form.get('email'),
      password: form.get('password'),
    });
    if (!parsed.success) {
      setErrors(fieldErrorsFromZod(parsed.error));
      return;
    }
    setErrors({});
    signUpAndIn.mutate(parsed.data);
  }

  // A form-level message only when no field explains the failure.
  const showFormError = signUpAndIn.isError && Object.keys(errors).length === 0;

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <FormField
        id="organizationName"
        name="organizationName"
        label="Organization name"
        autoComplete="organization"
        error={errors.organizationName}
      />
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
        // Tells password managers to suggest a new strong password here.
        autoComplete="new-password"
        hint={`At least ${String(PASSWORD_MIN)} characters. A few unrelated words make a strong, memorable password.`}
        error={errors.password}
      />
      {showFormError ? (
        <p role="alert" className="text-destructive text-sm">
          {describeFailure(signUpAndIn.error)}
        </p>
      ) : null}
      <Button type="submit" disabled={signUpAndIn.isPending}>
        {signUpAndIn.isPending ? 'Creating your account…' : 'Create account'}
      </Button>
      <p className="text-muted-foreground text-center text-sm">
        Already have an account?{' '}
        <Link href="/login" className="text-foreground underline underline-offset-4">
          Sign in
        </Link>
      </p>
    </form>
  );
}
