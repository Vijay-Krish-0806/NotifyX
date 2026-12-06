/**
 * The authenticator port: "here is a request; who sent it, and for which tenant?"
 *
 * The guard knows WHEN to authenticate (which strategy a route needs). An authenticator knows
 * HOW (verify a session token, look up an API key). Keeping the two apart is the Strategy
 * pattern: the guard holds two authenticators behind one interface and picks by route, and
 * each one can be built, replaced and tested on its own.
 *
 * The session token is bound to BearerSessionAuthenticator (session/). The API key token stays
 * bound to RejectAllAuthenticator, so /v1/* routes answer 401 until M3 step 3b.
 */
import type { TenantContext } from '@notifyx/core';
import type { Request } from 'express';

/**
 * A result instead of `TenantContext | null`: "this credential is not valid" is a normal
 * answer, not a failure, and the union makes the caller handle both cases by name. A real
 * failure (the database is down) is thrown instead, and the guard lets it become a 500, never
 * a 200: an error must not open the door.
 */
export type AuthenticationResult =
  | { readonly authenticated: true; readonly tenant: TenantContext }
  | { readonly authenticated: false };

export interface Authenticator {
  /**
   * The `WWW-Authenticate` value for a 401 (RFC 9110 section 11.6.1 says a 401 MUST carry one):
   * it tells the client which scheme to retry with, e.g. 'Bearer realm="notifyx-console"'.
   * Optional only because the placeholder has no scheme yet.
   */
  readonly challenge?: string;

  /**
   * Gets the whole request because where the credential lives (a header, a cookie) is each
   * strategy's own decision, made in steps 2 and 3.
   */
  authenticate(request: Request): Promise<AuthenticationResult>;
}

// Symbols, like APP_CONFIG: Authenticator is an interface, which does not exist at runtime,
// so Nest needs an explicit key to find each implementation.
export const SESSION_AUTHENTICATOR = Symbol('SESSION_AUTHENTICATOR');
export const API_KEY_AUTHENTICATOR = Symbol('API_KEY_AUTHENTICATOR');

/** Fails closed: until a real authenticator is wired in, nobody gets in. */
export class RejectAllAuthenticator implements Authenticator {
  authenticate(): Promise<AuthenticationResult> {
    return Promise.resolve({ authenticated: false });
  }
}
