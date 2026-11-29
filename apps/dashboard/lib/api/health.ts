/**
 * Calls to the API's health endpoints, with the responses validated before use.
 *
 * Why validate our own API's responses? JSON from the network is untrusted input until
 * checked: a proxy error page, a half-deployed API version or a typo in a field name would
 * otherwise reach the UI as `undefined` and break it somewhere far from the cause. Parsing with
 * zod turns all of those into one clear error at the edge, and gives the UI exact types.
 */
import { z } from 'zod';
import { API_BASE_URL } from '@/lib/env';

const HTTP_OK = 200;
const HTTP_SERVICE_UNAVAILABLE = 503;

export const READINESS_STATUSES = ['ok', 'degraded', 'error', 'shutting_down'] as const;
export const DEPENDENCY_STATUSES = ['up', 'degraded', 'down'] as const;

const dependencySchema = z.object({
  status: z.enum(DEPENDENCY_STATUSES),
  // The API only ever sends "unreachable" here; never a raw error (see its dependency-checks.ts).
  message: z.string().optional(),
});

// The Terminus response shape. `details` lists every dependency checked; it can be missing
// in the "shutting_down" answer, so it defaults to empty.
const readinessSchema = z.object({
  status: z.enum(READINESS_STATUSES),
  details: z.record(z.string(), dependencySchema).default({}),
});

const livenessSchema = z.object({ status: z.literal('ok') });

export type Readiness = z.infer<typeof readinessSchema>;
export type ReadinessStatus = Readiness['status'];
export type DependencyStatus = z.infer<typeof dependencySchema>['status'];
export type Liveness = z.infer<typeof livenessSchema>;

/** The request reached the API, but the answer was not one we know how to read. */
export class UnexpectedResponseError extends Error {
  override readonly name = 'UnexpectedResponseError';
}

/**
 * GET /health/ready. Both 200 and 503 are normal answers: 503 means "a critical dependency is
 * down", which the page must SHOW, not treat as a failed request. Anything else, or a network
 * failure (fetch rejects), is an error.
 *
 * `signal` comes from TanStack Query, which aborts the request if the page unmounts or a newer
 * refresh replaces it.
 */
export async function fetchReadiness(signal?: AbortSignal): Promise<Readiness> {
  const response = await fetch(`${API_BASE_URL}/health/ready`, { signal, cache: 'no-store' });
  if (response.status !== HTTP_OK && response.status !== HTTP_SERVICE_UNAVAILABLE) {
    throw new UnexpectedResponseError(`Readiness answered HTTP ${String(response.status)}`);
  }
  return parseBody(response, readinessSchema);
}

/** GET /health/live: is the API process answering at all? */
export async function fetchLiveness(signal?: AbortSignal): Promise<Liveness> {
  const response = await fetch(`${API_BASE_URL}/health/live`, { signal, cache: 'no-store' });
  if (response.status !== HTTP_OK) {
    throw new UnexpectedResponseError(`Liveness answered HTTP ${String(response.status)}`);
  }
  return parseBody(response, livenessSchema);
}

async function parseBody<TSchema extends z.ZodType>(
  response: Response,
  schema: TSchema,
): Promise<z.infer<TSchema>> {
  // `unknown`, not the `any` that response.json() returns: the value must be checked first.
  const body: unknown = await response.json();
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new UnexpectedResponseError('The API response did not have the expected shape');
  }
  return result.data;
}
