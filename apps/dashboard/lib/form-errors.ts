/**
 * Turns validation results and API errors into what a form shows: a message per field, plus
 * one message for the form as a whole.
 *
 * Two sources, one shape:
 * - zod, in the browser, before sending: instant feedback for empty or too-short fields.
 * - the API's 400 `issues`, after sending: the API is the authority (a rule could change there
 *   first), so its messages are shown the same way, next to the field they name.
 */
import type { z } from 'zod';
import { ApiError } from '@/lib/api/api-error';

export type FieldErrors<Field extends string> = Partial<Record<Field, string>>;

/** The first zod message for each field. */
export function fieldErrorsFromZod<Field extends string>(error: z.ZodError): FieldErrors<Field> {
  const errors: FieldErrors<Field> = {};
  for (const issue of error.issues) {
    const field = String(issue.path[0]) as Field;
    errors[field] ??= issue.message;
  }
  return errors;
}

/** The API's 400 issues for the fields this form has; others are ignored. */
export function fieldErrorsFromApi<Field extends string>(
  error: unknown,
  fields: readonly Field[],
): FieldErrors<Field> {
  const errors: FieldErrors<Field> = {};
  if (!(error instanceof ApiError)) return errors;
  for (const issue of error.issues) {
    const field = fields.find((candidate) => candidate === issue.path);
    if (field !== undefined) errors[field] ??= issue.message;
  }
  return errors;
}

/**
 * The form-level message. fetch() rejects with a TypeError when the request never got an
 * answer (offline, API down, CORS refused): that is "unreachable", not "wrong password".
 */
export function describeFailure(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof TypeError)
    return 'Could not reach NotifyX. Check your connection and try again.';
  return 'Something went wrong. Please try again.';
}
