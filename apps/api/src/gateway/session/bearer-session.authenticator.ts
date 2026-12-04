/**
 * The session strategy for /console/* routes: reads `Authorization: Bearer <access token>` and
 * turns a valid token into the member's TenantContext.
 *
 * Why a header and not a cookie (the "token option A" decision): the dashboard keeps the access
 * token in memory and attaches it to each call itself. A browser never attaches an Authorization
 * header on its own, so a malicious site cannot make the browser send it: requests to these
 * routes are immune to CSRF without any extra check. (The refresh token, in step 2c, IS a cookie,
 * and gets its own CSRF defence.)
 *
 * No database lookup here: the token's signature is the proof (see access-tokens.ts).
 */
import { Injectable } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticationResult, Authenticator } from '../authenticator.js';
import { AccessTokens } from './access-tokens.js';

/**
 * RFC 6750 section 2.1: the scheme word "Bearer" (case-insensitive, like every HTTP auth scheme),
 * one space, then the token in the b64token alphabet. A JWT (base64url parts joined by dots) fits
 * it. Anything else, such as "Basic ...", a missing token or a second value, does not match and
 * is simply "not authenticated".
 */
const BEARER_HEADER = /^Bearer (?<token>[A-Za-z0-9\-._~+/]+=*)$/i;

@Injectable()
export class BearerSessionAuthenticator implements Authenticator {
  /**
   * Sent in `WWW-Authenticate` with every 401 from a session route (RFC 6750 section 3): it tells
   * the client which scheme to retry with. "realm" names the protected area.
   */
  readonly challenge = 'Bearer realm="notifyx-console"';

  constructor(private readonly accessTokens: AccessTokens) {}

  async authenticate(request: Request): Promise<AuthenticationResult> {
    const token = BEARER_HEADER.exec(request.headers.authorization ?? '')?.groups?.token;
    if (token === undefined) return { authenticated: false };

    const tenant = await this.accessTokens.verify(token);
    return tenant === undefined ? { authenticated: false } : { authenticated: true, tenant };
  }
}
