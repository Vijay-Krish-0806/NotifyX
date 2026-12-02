/**
 * The gateway module (plan 5.2): the only place for authentication and tenant resolution, and
 * later rate limiting and idempotency (M7). Feature modules never check credentials; they
 * receive a verified TenantContext through @Tenant().
 */
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuthGuard } from './auth.guard.js';
import {
  API_KEY_AUTHENTICATOR,
  RejectAllAuthenticator,
  SESSION_AUTHENTICATOR,
} from './authenticator.js';

@Module({
  providers: [
    // APP_GUARD makes AuthGuard run for every route of the whole app, whichever module
    // declares the controller. Registering it per controller with @UseGuards() would mean one
    // forgotten line leaves a controller unprotected.
    { provide: APP_GUARD, useClass: AuthGuard },
    // Placeholders until M3 steps 2 and 3: protected routes answer 401.
    { provide: SESSION_AUTHENTICATOR, useClass: RejectAllAuthenticator },
    { provide: API_KEY_AUTHENTICATOR, useClass: RejectAllAuthenticator },
  ],
})
export class GatewayModule {}
