/**
 * Validates a request body against a zod schema at the edge (plan 7.1: "validate every input at
 * the edge"). Everything after this call receives a typed, trusted value.
 *
 * On failure: 400 with, per problem, the field path and zod's message, for example
 *   { "statusCode": 400, "message": "Invalid request body",
 *     "issues": [{ "path": "password", "message": "Too small: expected string to have >=15 characters" }] }
 * Never the received VALUE: a body can hold a password, and error responses end up in browser
 * consoles, proxies and our own logs.
 *
 * A function rather than a Nest pipe for now: it is two lines at each call site, it keeps the
 * parsed type obvious, and the shared contracts package (packages/contracts, plan 5.3) will
 * bring a project-wide approach when the public API grows in M4.
 */
import { BadRequestException } from '@nestjs/common';
import type { z } from 'zod';

export function validateBody<Schema extends z.ZodType>(
  schema: Schema,
  body: unknown,
): z.output<Schema> {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new BadRequestException({
      statusCode: 400,
      message: 'Invalid request body',
      issues: result.error.issues.map((issue) => ({
        path: issue.path.map(String).join('.'),
        message: issue.message,
      })),
    });
  }
  return result.data;
}
