/**
 * The gateway's front door: runs before every route handler in the API (it is registered as a
 * global guard in gateway.module.ts) and decides whether the request may continue.
 *
 * A Nest guard is the right tool here because it runs after routing (so it knows which handler,
 * and that handler's decorators) but before the handler, pipes and interceptors. Returning true
 * lets the request through; throwing stops it.
 *
 * Decision table:
 *   no strategy declared  -> 500 and an error log: a developer forgot the decorator. Not 401,
 *                            because the caller did nothing wrong, and not "allow", because
 *                            an undecorated route must never be open by accident.
 *   'public'              -> allowed, no tenant.
 *   'session' / 'apiKey'  -> ask THAT strategy's authenticator only. A valid API key does not
 *                            open a console route, and a session does not open /v1/*.
 *   not authenticated     -> 401, with the strategy's WWW-Authenticate challenge.
 *   authenticator throws  -> the error propagates and Nest answers 500: fail closed.
 */
import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { type AuthStrategy, RequireAuth } from './auth-strategy.js';
import {
  API_KEY_AUTHENTICATOR,
  type Authenticator,
  SESSION_AUTHENTICATOR,
} from './authenticator.js';
import { HttpProblem } from '../http/problem.js';
import { attachTenant } from './request-tenant.js';

const UNAUTHORIZED = 401;

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(SESSION_AUTHENTICATOR) private readonly sessionAuthenticator: Authenticator,
    @Inject(API_KEY_AUTHENTICATOR) private readonly apiKeyAuthenticator: Authenticator,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const strategy = this.declaredStrategy(context);

    if (strategy === undefined) {
      throw new Error(
        `Route ${context.getClass().name}.${context.getHandler().name} declares no auth ` +
          'strategy. Add @Public(), @SessionAuth() or @ApiKeyAuth().',
      );
    }
    if (strategy === 'public') {
      return true;
    }

    const request = context.switchToHttp().getRequest<Request>();
    const authenticator =
      strategy === 'session' ? this.sessionAuthenticator : this.apiKeyAuthenticator;
    const result = await authenticator.authenticate(request);

    if (!result.authenticated) {
      // Set on the response before throwing: Nest's exception handler writes the 401 body on
      // this same response object, and headers already set stay on it.
      if (authenticator.challenge !== undefined) {
        context
          .switchToHttp()
          .getResponse<Response>()
          .setHeader('WWW-Authenticate', authenticator.challenge);
      }
      // The message is deliberately the same for "no credential", "wrong credential" and
      // "revoked credential": telling them apart helps an attacker probing keys, not a user.
      throw new HttpProblem(
        UNAUTHORIZED,
        'auth.unauthenticated',
        'A valid credential is required for this endpoint',
      );
    }

    attachTenant(request, result.tenant);
    return true;
  }

  /**
   * Method first, then class: a @Public() method inside a @SessionAuth() controller wins.
   *
   * The `| undefined` return type is the point of this method. Nest 12.6.3 types the lookup
   * as AuthStrategy, as if every route had the decorator, but on an undecorated route the
   * metadata is missing and the value is undefined. Inline, TypeScript would trust Nest's type
   * and call the `=== undefined` check impossible (lint flags it), hiding the one case this
   * guard exists to catch.
   */
  private declaredStrategy(context: ExecutionContext): AuthStrategy | undefined {
    return this.reflector.getAllAndOverride(RequireAuth, [
      context.getHandler(),
      context.getClass(),
    ]);
  }
}
