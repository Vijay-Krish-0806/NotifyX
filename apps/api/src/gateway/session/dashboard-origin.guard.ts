/**
 * CSRF defence for the endpoints that read or set the refresh cookie: the request must come
 * from a page on the dashboard's origin, as the browser's `Origin` header proves.
 *
 * The attack it stops (Cross-Site Request Forgery): a page on evil.example submits a form to
 * POST /console/auth/refresh. The browser attaches cookies by destination, not by who asked, so
 * without defences the request would arrive WITH the victim's refresh cookie. The attacker
 * cannot read the answer (CORS), but the request still has effects: a refresh rotates the
 * token, a logout signs the victim out, and a login could sign the victim into the ATTACKER's
 * account (login CSRF), where whatever they type is visible to the attacker.
 *
 * Two layers, so one browser bug or misconfiguration is not enough:
 *   1. SameSite=Strict on the cookie (refresh-cookie.ts): the browser leaves the cookie off
 *      cross-site requests. It does nothing for login, which needs no cookie to be abused.
 *   2. This guard: the server itself refuses any request whose Origin is not the dashboard.
 *
 * Why the Origin header can be trusted here: page scripts cannot set or change it (it is a
 * "forbidden header" in the Fetch standard), and browsers send it on every POST and on every
 * cross-origin request, which every dashboard call is (port 3001 to port 3000). A missing Origin
 * therefore means "not a browser page", and is refused too: these endpoints exist only for the
 * dashboard, and failing closed is the gateway's rule. (curl can send any Origin it likes, but
 * curl has no victim's cookies to abuse: CSRF needs the victim's browser.)
 *
 * 403, not 401: the caller may be fully entitled; it is the request's context that is refused.
 */
import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { APP_CONFIG } from '../../config/app-config.module.js';
import type { AppConfig } from '../../config/config.schema.js';
import { HttpProblem } from '../../http/problem.js';

const FORBIDDEN = 403;

@Injectable()
export class DashboardOriginGuard implements CanActivate {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const origin = context.switchToHttp().getRequest<Request>().headers.origin;
    // Exact string comparison, like CORS: "http://127.0.0.1:3001.evil.example" and
    // "null" (sent by sandboxed frames and some redirects) are simply not equal.
    if (origin !== this.config.dashboard.origin) {
      throw new HttpProblem(
        FORBIDDEN,
        'auth.origin_not_allowed',
        'This endpoint accepts requests from the dashboard only',
      );
    }
    return true;
  }
}
