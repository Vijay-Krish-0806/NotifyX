/**
 * The notifications feature module: POST /v1/notifications ("send event X to person Y").
 *
 * Its one provider is core's SendNotification use case, assembled here from the ports
 * InfrastructureModule provides. This is the COMPOSITION ROOT for sending: the one place that
 * decides "the Unit of Work is Prisma, the resolver reads provider_configs, the renderer is
 * mustache". The use case itself names none of them, so the e2e tests swap any port (a fake
 * resolver instead of real SMTP) without touching it.
 *
 * Why the controller gets the use case directly, with no NotificationsService between them:
 * SendNotification already IS the application service (it orders the steps and owns the
 * transactions). A Nest service around it would only pass the same arguments on.
 */
import { Module } from '@nestjs/common';
import {
  type Clock,
  type IdGenerator,
  type ProviderResolver,
  SendNotification,
  type TemplateRenderer,
  type UnitOfWork,
} from '@notifyx/core';
import {
  CLOCK,
  ID_GENERATOR,
  PROVIDER_RESOLVER,
  TEMPLATE_RENDERER,
  UNIT_OF_WORK,
} from '@notifyx/infrastructure';
import { NotificationsController } from './notifications.controller.js';

@Module({
  controllers: [NotificationsController],
  providers: [
    {
      // The class itself is the token: the controller asks for `SendNotification` by type.
      provide: SendNotification,
      // useFactory because SendNotification is a plain core class (core imports no Nest, so it
      // has no @Injectable and no @Inject); Nest hands these five, in this order, to the factory.
      inject: [UNIT_OF_WORK, PROVIDER_RESOLVER, TEMPLATE_RENDERER, ID_GENERATOR, CLOCK],
      useFactory: (
        unitOfWork: UnitOfWork,
        providers: ProviderResolver,
        renderer: TemplateRenderer,
        ids: IdGenerator,
        clock: Clock,
      ) => new SendNotification({ unitOfWork, providers, renderer, ids, clock }),
    },
  ],
})
export class NotificationsModule {}
