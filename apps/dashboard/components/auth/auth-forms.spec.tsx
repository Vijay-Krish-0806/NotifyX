/**
 * The login and sign-up forms against a stubbed API: what the member sees for each answer, and
 * where they are sent on success. No real network, no real router.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { endSession } from '@/lib/api/session';
import { LoginForm } from './login-form';
import { SignUpForm } from './signup-form';

const replace = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace }),
  usePathname: () => '/login',
}));

const ME = {
  organizationId: 'org-1',
  memberId: 'member-1',
  email: 'wile@acme.example',
  organizationName: 'Acme',
};
const TOKENS = { accessToken: 'T1', tokenType: 'Bearer', expiresIn: 900 };
const json = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Answers by path; records every path asked for. */
function stubApi(answers: Record<string, Response>): string[] {
  const paths: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      const path = url.replace('http://api.test', '');
      paths.push(path);
      return Promise.resolve(answers[path]?.clone() ?? json(500));
    }),
  );
  return paths;
}

function renderWithQuery(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

function fill(label: string, value: string): void {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function submit(buttonName: string): void {
  const form = screen.getByRole('button', { name: buttonName }).closest('form');
  if (form === null) throw new Error('No form');
  fireEvent.submit(form);
}

beforeEach(() => {
  endSession();
  replace.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('LoginForm', () => {
  it('asks for both fields before calling the API', () => {
    const paths = stubApi({});
    renderWithQuery(<LoginForm next="/status" />);

    submit('Sign in');

    expect(screen.getByText('Enter your email')).toBeInTheDocument();
    expect(screen.getByText('Enter your password')).toBeInTheDocument();
    expect(paths).toEqual([]);
  });

  it('marks an invalid field for screen readers and points it at the message', () => {
    stubApi({});
    renderWithQuery(<LoginForm next="/status" />);

    submit('Sign in');

    const email = screen.getByLabelText('Email');
    expect(email).toHaveAttribute('aria-invalid', 'true');
    expect(email).toHaveAccessibleDescription('Enter your email');
  });

  it('says only "invalid email or password" for a 401', async () => {
    stubApi({
      '/console/auth/login': json(401, {
        title: 'Unauthorized',
        detail: 'Invalid email or password',
        code: 'auth.invalid_credentials',
      }),
    });
    renderWithQuery(<LoginForm next="/status" />);

    fill('Email', 'wile@acme.example');
    fill('Password', 'wrong password!');
    submit('Sign in');

    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid email or password.');
    expect(replace).not.toHaveBeenCalled();
  });

  it('signs in, loads the profile, and goes to the page that sent the member here', async () => {
    const paths = stubApi({
      '/console/auth/login': json(200, TOKENS),
      '/console/me': json(200, ME),
    });
    renderWithQuery(<LoginForm next="/status" />);

    fill('Email', 'wile@acme.example');
    fill('Password', 'correct horse battery staple');
    submit('Sign in');

    await waitFor(() => {
      expect(replace).toHaveBeenCalledWith('/status');
    });
    expect(paths).toEqual(['/console/auth/login', '/console/me']);
  });

  it('explains a network failure as "could not reach", not as a wrong password', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
    );
    renderWithQuery(<LoginForm next="/status" />);

    fill('Email', 'wile@acme.example');
    fill('Password', 'correct horse battery staple');
    submit('Sign in');

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not reach NotifyX');
  });
});

describe('SignUpForm', () => {
  function fillAll(password = 'correct horse battery staple'): void {
    fill('Organization name', 'Acme');
    fill('Email', 'wile@acme.example');
    fill('Password', password);
  }

  it('applies the 15-character password rule before calling the API', () => {
    const paths = stubApi({});
    renderWithQuery(<SignUpForm />);

    fillAll('Tr0ub4dor&3!');
    submit('Create account');

    expect(screen.getByText('Use at least 15 characters')).toBeInTheDocument();
    expect(paths).toEqual([]);
  });

  it('puts "already registered" next to the email for a 409', async () => {
    stubApi({
      '/console/auth/register': json(409, {
        title: 'Conflict',
        detail: 'taken',
        code: 'account.email_already_registered',
      }),
    });
    renderWithQuery(<SignUpForm />);

    fillAll();
    submit('Create account');

    expect(
      await screen.findByText(/An account with this email already exists/),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Email')).toHaveAttribute('aria-invalid', 'true');
  });

  it('shows the API’s field messages next to their fields', async () => {
    stubApi({
      '/console/auth/register': json(400, {
        title: 'Bad Request',
        detail: 'The request body is invalid',
        code: 'request.invalid_body',
        errors: [{ pointer: '#/organizationName', detail: 'Too long' }],
      }),
    });
    renderWithQuery(<SignUpForm />);

    fillAll();
    submit('Create account');

    expect(await screen.findByText('Too long')).toBeInTheDocument();
    expect(screen.getByLabelText('Organization name')).toHaveAttribute('aria-invalid', 'true');
  });

  it('creates the account, signs straight in, and opens the console', async () => {
    const paths = stubApi({
      '/console/auth/register': json(201, { organizationId: 'org-1', memberId: 'member-1' }),
      '/console/auth/login': json(200, TOKENS),
      '/console/me': json(200, ME),
    });
    renderWithQuery(<SignUpForm />);

    fillAll();
    submit('Create account');

    await waitFor(() => {
      expect(replace).toHaveBeenCalledWith('/');
    });
    expect(paths).toEqual(['/console/auth/register', '/console/auth/login', '/console/me']);
  });
});
