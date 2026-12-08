/**
 * An HTTP answer from our API that is not a success, with what the UI needs to explain it.
 *
 * Every API error is a problem+json body (RFC 9457, see the API's http/problem.ts):
 *   { title, status, detail, code, requestId, errors?: [{ pointer: '#/password', detail }] }
 * - `detail` is the sentence to show a person.
 * - `code` is what code branches on ('auth.invalid_credentials'), never the sentence.
 * - `errors` name invalid fields by JSON Pointer. Turned into plain field paths here
 *   ('#/password' -> 'password'), so a form can put each message next to its field instead of
 *   one vague banner.
 *
 * Parsing is tolerant: a proxy or a crashed server can answer with HTML or nothing at all, and
 * that must still become a readable ApiError, not a second error while reporting the first.
 */
import { z } from 'zod';

const problemSchema = z.object({
  title: z.string().optional(),
  detail: z.string().optional(),
  code: z.string().optional(),
  requestId: z.string().optional(),
  errors: z.array(z.object({ pointer: z.string(), detail: z.string() })).optional(),
});

export interface FieldIssue {
  /** The field, dot-separated for nested ones: 'password', 'profile.color'. */
  readonly path: string;
  readonly message: string;
}

export class ApiError extends Error {
  override readonly name = 'ApiError';

  constructor(
    readonly status: number,
    message: string,
    readonly issues: readonly FieldIssue[] = [],
    /** The API's stable error code; undefined when the body was not a problem. */
    readonly code?: string,
    /** Quote it in a bug report: it finds this exact request in the API's logs. */
    readonly requestId?: string,
  ) {
    super(message);
  }

  /** Reads an error response's body, tolerating bodies that are not our JSON shape. */
  static async from(response: Response): Promise<ApiError> {
    const body: unknown = await response.json().catch(() => undefined);
    const parsed = problemSchema.safeParse(body);
    const problem = parsed.success ? parsed.data : {};
    return new ApiError(
      response.status,
      problem.detail ?? problem.title ?? `HTTP ${String(response.status)}`,
      (problem.errors ?? []).map((error) => ({
        path: fieldPathFromPointer(error.pointer),
        message: error.detail,
      })),
      problem.code,
      problem.requestId,
    );
  }
}

/**
 * '#/profile/color' -> 'profile.color'; '#' (the whole body) -> ''. Undoes the API's JSON
 * Pointer escaping (RFC 6901): '~1' back to '/', then '~0' back to '~'. The reverse order of
 * encoding, or '~01' would decode wrongly.
 */
export function fieldPathFromPointer(pointer: string): string {
  return pointer
    .replace(/^#?\/?/, '')
    .split('/')
    .map((segment) => segment.replaceAll('~1', '/').replaceAll('~0', '~'))
    .join('.');
}
