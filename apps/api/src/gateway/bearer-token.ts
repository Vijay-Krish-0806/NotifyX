/**
 * Reads `Authorization: Bearer <token>`, shared by both strategies: console sessions send an
 * access token this way, customer servers an API key. One parser means the two surfaces cannot
 * drift apart in what they accept.
 *
 * RFC 6750 section 2.1: the scheme word "Bearer" (case-insensitive, like every HTTP auth scheme),
 * one space, then the token in the b64token alphabet. A JWT (base64url parts joined by dots) and
 * an API key (letters, digits and '_') both fit it. Anything else, such as "Basic ...", a missing
 * token or a second value, does not match and is simply "no token".
 */
import type { Request } from 'express';

const BEARER_HEADER = /^Bearer (?<token>[A-Za-z0-9\-._~+/]+=*)$/i;

export function readBearerToken(request: Request): string | undefined {
  return BEARER_HEADER.exec(request.headers.authorization ?? '')?.groups?.token;
}
