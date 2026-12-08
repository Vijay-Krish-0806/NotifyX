/**
 * The end-users feature module: the customer's users, whom NotifyX notifies (/v1/end-users).
 *
 * A feature module, like account: it receives a verified tenant from the gateway through
 * @Tenant() and does no authentication of its own (hard rule 3).
 */
import { Module } from '@nestjs/common';
import { EndUsersController } from './end-users.controller.js';
import { EndUsersService } from './end-users.service.js';

@Module({ controllers: [EndUsersController], providers: [EndUsersService] })
export class EndUsersModule {}
