/**
 * The account feature module: who the caller is, as seen from the console (GET /console/me,
 * a member) and from the public API (GET /v1/me, an API key). A feature module, not part of the gateway: it receives an already-verified tenant and
 * does no authentication of its own (plan 5.2). Sign-up and login stay in the gateway, because
 * creating credentials and checking them IS authentication (hard rule 3).
 */
import { Module } from '@nestjs/common';
import { AccountService } from './account.service.js';
import { ApiKeyIdentityController } from './api-key-identity.controller.js';
import { MeController } from './me.controller.js';

@Module({ controllers: [MeController, ApiKeyIdentityController], providers: [AccountService] })
export class AccountModule {}
