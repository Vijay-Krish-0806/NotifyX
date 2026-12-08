/**
 * The API's one error format: Problem Details for HTTP APIs (RFC 9457), media type
 * `application/problem+json`. Every failed request, whatever went wrong, gets a body like
 *
 *   { "type": "about:blank", "title": "Not Found", "status": 404,
 *     "detail": "API key not found", "code": "api_key.not_found", "requestId": "9b1c..." }
 *
 * Why a standard shape: a client (the dashboard, a customer's backend, an SDK) needs ONE way to
 * read every error. Without it, each endpoint invents its own fields and every caller grows a
 * special case per endpoint.
 *
 * The members, and why each is there:
 * - `type`: RFC 9457's identifier for the KIND of problem. We send "about:blank", which the RFC
 *   defines as "nothing beyond the HTTP status". The RFC prefers a URL that documents the
 *   problem, but we own no domain; a made-up URL would be a lie, and changing a type later is a
 *   breaking change for clients. So the stable identifier is our own `code` member instead.
 * - `title`: with about:blank the RFC says it SHOULD be the status phrase ("Not Found").
 * - `status`: repeats the HTTP status, for clients that only see the body (a log line, a queue).
 * - `detail`: this occurrence, in words that help the caller fix it. Never debugging internals:
 *   no stack traces, SQL or hostnames (RFC 9457 section 5). Humans read it; code must not parse it.
 * - `code` (extension member): the stable, machine-readable reason, e.g. 'auth.invalid_credentials'.
 *   Clients branch on this, never on `detail`, so wording can change without breaking anyone.
 *   Every code is listed in docs/ARCHITECTURE.md ("Errors").
 * - `requestId` (extension member): the same ID as the x-request-id header and every log line of
 *   the request. A customer pastes it into a support ticket; we search the logs for it.
 * - `errors` (extension member, only for invalid input): one entry per problem, shaped like the
 *   RFC's own validation example: a JSON Pointer to the field and a message.
 */
import { STATUS_CODES } from 'node:http';

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

/** One invalid field. `pointer` is a JSON Pointer (RFC 6901) in fragment form: "#/password". */
export interface ProblemFieldError {
  readonly pointer: string;
  readonly detail: string;
}

export interface ProblemDetails {
  readonly type: 'about:blank';
  readonly title: string;
  readonly status: number;
  readonly detail: string;
  readonly code: string;
  readonly requestId: string;
  readonly errors?: readonly ProblemFieldError[];
}

/**
 * Thrown by API code (controllers, guards, edge helpers) to end a request with a specific
 * problem. The global ProblemDetailsFilter turns it into the response.
 *
 * Why our own class and not Nest's NotFoundException and friends: those carry a status and a
 * message, but no stable code, so a client would have to match on English text. The lint config
 * bans them in apps/api, so every error a route sends has a code.
 *
 * Domain rules do NOT throw this: core knows nothing about HTTP. Core throws a DomainError, and
 * the filter maps its code to a status (see domain-error-statuses.ts).
 */
export class HttpProblem extends Error {
  override readonly name = 'HttpProblem';

  constructor(
    readonly status: number,
    readonly code: string,
    readonly detail: string,
    readonly errors?: readonly ProblemFieldError[],
  ) {
    super(detail);
  }
}

/** The RFC's recommended title for an about:blank problem: the HTTP status phrase. */
export function statusTitle(status: number): string {
  // Node's own table of status phrases (404 -> 'Not Found'); every status we send is in it.
  return STATUS_CODES[status] ?? 'Error';
}

/**
 * Builds a JSON Pointer to a field from its path, e.g. ['profile', 'color'] -> '#/profile/color'.
 * The empty path is the whole body: '#'. Not '#/', which points at a member named "" (a key
 * that is the empty string), a different place.
 *
 * RFC 6901 escaping: '~' becomes '~0' and '/' becomes '~1', in that order. Without it, a key
 * that contains a slash ("a/b") would point at the wrong place (key "a", then key "b").
 */
// PropertyKey (string | number | symbol) because that is the type of a zod issue path. A JSON
// body never has symbol keys, so in practice the segments are field names and array indexes.
export function toJsonPointer(path: readonly PropertyKey[]): string {
  const segments = path.map((segment) =>
    String(segment).replaceAll('~', '~0').replaceAll('/', '~1'),
  );
  return `#${segments.map((segment) => `/${segment}`).join('')}`;
}
