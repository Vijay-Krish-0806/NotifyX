/**
 * Console sign-up, login, refresh and logout: POST /console/auth/register, /login, /refresh and
 * /logout.
 *
 * @Public(): nobody has a session before signing up or logging in, and refresh is how a client
 * whose access token expired gets a new one, so it cannot require that token. Refresh
 * authenticates by its own credential, the refresh cookie, still inside the gateway (hard
 * rule 3). Logout likewise needs only the cookie: it must work even after the access token
 * expired. The rest of /console/* is @SessionAuth().
 *
 * @UseGuards(DashboardOriginGuard): every endpoint here exists for the dashboard only, and three
 * of them read or set the refresh cookie, so all refuse requests from any other origin (CSRF,
 * see the guard). It runs after the global AuthGuard, which lets @Public() routes through.
 *
 * The controller only translates HTTP to the service and back: validate the body, call, turn
 * the outcome into a response. No auth logic lives here. A domain error such as
 * EmailAlreadyRegisteredError is not caught here: the global ProblemDetailsFilter maps it to its
 * status (409, see http/domain-error-statuses.ts), the same way for every route.
 */
import {
  Body,
  Controller,
  Header,
  HttpCode,
  Inject,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { APP_CONFIG } from '../../config/app-config.module.js';
import type { AppConfig } from '../../config/config.schema.js';
import { HttpProblem } from '../../http/problem.js';
import { validateBody } from '../../http/validate-body.js';
import { Public } from '../auth-strategy.js';
import { DashboardOriginGuard } from '../session/dashboard-origin.guard.js';
import {
  clearRefreshCookie,
  readRefreshCookie,
  setRefreshCookie,
} from '../session/refresh-cookie.js';
import { ConsoleAuthService, type Registered, type SessionTokens } from './console-auth.service.js';
import { loginBodySchema, registerBodySchema } from './console-auth.schemas.js';

const UNAUTHORIZED = 401;

/**
 * The field names follow OAuth 2.0's token response (RFC 6749 section 5.1) in camelCase, so the
 * shape is familiar: the token, how to send it ("Bearer"), and seconds until it expires, so the
 * dashboard can refresh just before instead of waiting for a 401.
 *
 * The refresh token is NOT in the body: it goes in an HttpOnly cookie, out of JavaScript's reach.
 */
export interface LoginResponse {
  readonly accessToken: string;
  readonly tokenType: 'Bearer';
  readonly expiresIn: number;
}

@Public()
@UseGuards(DashboardOriginGuard)
@Controller('console/auth')
export class ConsoleAuthController {
  constructor(
    private readonly auth: ConsoleAuthService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Post('register')
  @HttpCode(201)
  register(@Body() body: unknown): Promise<Registered> {
    const input = validateBody(registerBodySchema, body);
    // A taken email throws EmailAlreadyRegisteredError, which becomes a 409 problem in the
    // global filter. The enumeration trade-off is explained next to that mapping.
    return this.auth.register(input);
  }

  @Post('login')
  @HttpCode(200)
  // A response carrying a token must never be stored by a browser cache or a proxy, where the
  // next user of a shared computer, or the proxy's operator, could read it (RFC 6749 5.1).
  @Header('Cache-Control', 'no-store')
  async login(
    @Body() body: unknown,
    // passthrough: we only add a cookie; Nest still sends the returned body as usual.
    @Res({ passthrough: true }) response: Response,
  ): Promise<LoginResponse> {
    const { email, password } = validateBody(loginBodySchema, body);
    const outcome = await this.auth.logIn(email, password);
    if (!outcome.loggedIn) {
      // One message for "no such email" and "wrong password", so it reveals neither.
      throw new HttpProblem(UNAUTHORIZED, 'auth.invalid_credentials', 'Invalid email or password');
    }
    return this.respondWith(outcome, response);
  }

  /**
   * Trades the refresh cookie for a new access token and a new refresh cookie (rotation). The
   * old refresh token stops working at once. No body: the cookie is the whole credential.
   */
  @Post('refresh')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<LoginResponse> {
    const presented = readRefreshCookie(request);
    const outcome = presented === undefined ? undefined : await this.auth.refresh(presented);
    if (outcome?.refreshed !== true) {
      // Delete the dead cookie, so the browser stops sending a token that can never work.
      clearRefreshCookie(response, this.config);
      throw new HttpProblem(
        UNAUTHORIZED,
        'auth.refresh_rejected',
        'The session has ended. Sign in again.',
      );
    }
    return this.respondWith(outcome, response);
  }

  /**
   * Ends this login: its whole token family is revoked and the cookie deleted. Always 204, with
   * or without a valid cookie: the caller wants to be signed out, and after this they are.
   * Answering differently for an unknown cookie would only tell a prober which tokens exist.
   */
  @Post('logout')
  @HttpCode(204)
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    const presented = readRefreshCookie(request);
    if (presented !== undefined) await this.auth.logOut(presented);
    clearRefreshCookie(response, this.config);
  }

  private respondWith(tokens: SessionTokens, response: Response): LoginResponse {
    setRefreshCookie(response, tokens.refreshToken, this.config);
    return {
      accessToken: tokens.accessToken.token,
      tokenType: 'Bearer',
      expiresIn: tokens.accessToken.expiresInSeconds,
    };
  }
}
