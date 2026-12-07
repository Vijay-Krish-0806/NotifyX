/**
 * Validates a request body against a zod schema at the edge (plan 7.1: "validate every input at
 * the edge"). Everything after this call receives a typed, trusted value.
 *
 * On failure: a 400 problem (see problem.ts) with one entry per invalid field, for example
 *   { "type": "about:blank", "title": "Bad Request", "status": 400, "code": "request.invalid_body",
 *     "detail": "The request body is invalid", "requestId": "...",
 *     "errors": [{ "pointer": "#/password", "detail": "Must be at least 15 characters" }] }
 * Never the received VALUE: a body can hold a password, and error responses end up in browser
 * consoles, proxies and our own logs.
 *
 * Why 400 and not 422 (RFC 9457's own validation example uses 422): plan 7.2 gives 422 a
 * specific meaning, "this Idempotency-Key was already used with a different body" (M4 step 5).
 * Keeping 422 for that one case lets a client tell the two apart by status alone.
 *
 * A function rather than a Nest pipe for now: it is two lines at each call site and keeps the
 * parsed type obvious. The shared contracts package (M4 step 1) may change where schemas live,
 * not how they are applied.
 */
import type { z } from 'zod';
import { HttpProblem, toJsonPointer } from './problem.js';

const BAD_REQUEST = 400;

export function validateBody<Schema extends z.ZodType>(
  schema: Schema,
  body: unknown,
): z.output<Schema> {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new HttpProblem(
      BAD_REQUEST,
      'request.invalid_body',
      'The request body is invalid',
      result.error.issues.map((issue) => ({
        pointer: toJsonPointer(issue.path),
        detail: issue.message,
      })),
    );
  }
  return result.data;
}
