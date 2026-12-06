/**
 * The gateway module (plan 5.2): the only place for authentication and tenant resolution, and
 * later rate limiting and idempotency (M7). Feature modules never check credentials; they
 * receive a verified TenantContext through @Tenant().
 */
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ApiKeysController } from './api-keys/api-keys.controller.js';
import { ApiKeysService } from './api-keys/api-keys.service.js';
import { AuthGuard } from './auth.guard.js';
import {
  API_KEY_AUTHENTICATOR,
  RejectAllAuthenticator,
  SESSION_AUTHENTICATOR,
} from './authenticator.js';
import { ConsoleAuthController } from './console-auth/console-auth.controller.js';
import { ConsoleAuthService } from './console-auth/console-auth.service.js';
import { AccessTokens } from './session/access-tokens.js';
import { BearerSessionAuthenticator } from './session/bearer-session.authenticator.js';
import { RefreshTokens } from './session/refresh-tokens.js';

@Module({
  controllers: [ConsoleAuthController, ApiKeysController],
  providers: [
    ConsoleAuthService,
    ApiKeysService,
    // Deliberately not exported: only the gateway issues and checks tokens (hard rule 3).
    AccessTokens,
    RefreshTokens,
    // APP_GUARD makes AuthGuard run for every route of the whole app, whichever module
    // declares the controller. Registering it per controller with @UseGuards() would mean one
    // forgotten line leaves a controller unprotected.
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: SESSION_AUTHENTICATOR, useClass: BearerSessionAuthenticator },
    // Placeholder until M3 step 3b: /v1/* routes answer 401.
    { provide: API_KEY_AUTHENTICATOR, useClass: RejectAllAuthenticator },
  ],
})
export class GatewayModule {}
