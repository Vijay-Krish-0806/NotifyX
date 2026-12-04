/**
 * Console sign-up and login: POST /console/auth/register and POST /console/auth/login.
 *
 * @Public(): nobody has a session before signing up or logging in. The rest of /console/* will
 * be @SessionAuth().
 *
 * The controller only translates HTTP to the service and back: validate the body, call, map
 * the domain outcome to a status code. No auth logic lives here.
 */
import {
  Body,
  ConflictException,
  Controller,
  Header,
  HttpCode,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { EmailAlreadyRegisteredError } from '@notifyx/core';
import { validateBody } from '../../http/validate-body.js';
import { Public } from '../auth-strategy.js';
import { ConsoleAuthService, type Registered } from './console-auth.service.js';
import { loginBodySchema, registerBodySchema } from './console-auth.schemas.js';

/**
 * The field names follow OAuth 2.0's token response (RFC 6749 section 5.1) in camelCase, so the
 * shape is familiar: the token, how to send it ("Bearer"), and seconds until it expires, so the
 * dashboard can refresh just before instead of waiting for a 401.
 */
export interface LoginResponse {
  readonly accessToken: string;
  readonly tokenType: 'Bearer';
  readonly expiresIn: number;
}

@Public()
@Controller('console/auth')
export class ConsoleAuthController {
  constructor(private readonly auth: ConsoleAuthService) {}

  @Post('register')
  @HttpCode(201)
  async register(@Body() body: unknown): Promise<Registered> {
    const input = validateBody(registerBodySchema, body);
    try {
      return await this.auth.register(input);
    } catch (error) {
      if (error instanceof EmailAlreadyRegisteredError) {
        // Trade-off, on purpose: this tells the caller the email has an account, which an
        // attacker can use to list accounts. The alternative (always "check your inbox", then
        // email the owner) needs an email-verification flow we do not have yet. Rate limiting
        // in M7 makes listing slow; revisit if sign-up gets email verification.
        throw new ConflictException('An account with this email already exists');
      }
      throw error;
    }
  }

  @Post('login')
  @HttpCode(200)
  // A response carrying a token must never be stored by a browser cache or a proxy, where the
  // next user of a shared computer, or the proxy's operator, could read it (RFC 6749 5.1).
  @Header('Cache-Control', 'no-store')
  async login(@Body() body: unknown): Promise<LoginResponse> {
    const { email, password } = validateBody(loginBodySchema, body);
    const outcome = await this.auth.logIn(email, password);
    if (!outcome.loggedIn) {
      // One message for "no such email" and "wrong password", so it reveals neither.
      throw new UnauthorizedException('Invalid email or password');
    }
    return {
      accessToken: outcome.accessToken.token,
      tokenType: 'Bearer',
      expiresIn: outcome.accessToken.expiresInSeconds,
    };
  }
}
