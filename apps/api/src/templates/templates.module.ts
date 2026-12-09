/**
 * The templates feature module: "what to send" per event and channel (/console/templates).
 *
 * A feature module, like end-users: it receives a verified tenant from the gateway through
 * @Tenant() and does no authentication of its own (hard rule 3).
 */
import { Module } from '@nestjs/common';
import { TemplatesController } from './templates.controller.js';
import { TemplatesService } from './templates.service.js';

@Module({ controllers: [TemplatesController], providers: [TemplatesService] })
export class TemplatesModule {}
