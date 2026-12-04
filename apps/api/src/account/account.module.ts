/**
 * The account feature module: the signed-in member and their organization, as seen from the
 * console. A feature module, not part of the gateway: it receives an already-verified tenant and
 * does no authentication of its own (plan 5.2). Sign-up and login stay in the gateway, because
 * creating credentials and checking them IS authentication (hard rule 3).
 */
import { Module } from '@nestjs/common';
import { MeController } from './me.controller.js';

@Module({ controllers: [MeController] })
export class AccountModule {}
