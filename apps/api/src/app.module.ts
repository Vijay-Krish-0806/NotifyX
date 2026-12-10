import { type DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { InfrastructureModule } from '@notifyx/infrastructure';
import { LoggerModule } from 'nestjs-pino';
import { AccountModule } from './account/account.module.js';
import { APP_CONFIG, AppConfigModule } from './config/app-config.module.js';
import type { AppConfig } from './config/config.schema.js';
import { EndUsersModule } from './end-users/end-users.module.js';
import { GatewayModule } from './gateway/gateway.module.js';
import { HealthModule } from './health/health.module.js';
import { ProblemDetailsFilter } from './http/problem-details.filter.js';
import { buildLoggerParams } from './logging/logger-params.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { TemplatesModule } from './templates/templates.module.js';

// Shows up in broker logs and metrics, so you can tell the API's connections from the worker's.
const KAFKA_CLIENT_ID = 'notifyx-api';

/**
 * The root module: the "composition root", the one place where the app is assembled from
 * its parts. Its input is config that main.ts has already validated, so nothing below can
 * start with a bad value.
 *
 * It is a dynamic module (register(config)) instead of a fixed @Module({ imports: [...] })
 * because the config is only known at runtime. Tests use this to pass their own config
 * without touching environment variables.
 */
@Module({})
export class AppModule {
  static register(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        // Global, so every other module can inject APP_CONFIG. (Import order does not
        // matter: Nest resolves the whole dependency graph before creating anything.)
        AppConfigModule.forRoot(config),

        // forRootAsync + inject: Nest resolves APP_CONFIG from the container and passes it
        // to useFactory. This is DI in action: the logger setup asks for config, not
        // process.env.
        // Register LoggerModule only here, once. Importing it in another module adds the
        // request-logging middleware a second time and every request is logged twice.
        LoggerModule.forRootAsync({
          inject: [APP_CONFIG],
          useFactory: (appConfig: AppConfig) => buildLoggerParams(appConfig),
        }),

        // One set of clients for the whole process: the Postgres pool, Redis and Kafka.
        InfrastructureModule.forRoot({
          postgres: { url: config.database.url },
          redis: { url: config.redis.url },
          kafka: { brokers: config.kafka.brokers, clientId: KAFKA_CLIENT_ID },
          // The API sends (synchronously, M4), so it holds the key to tenants' credentials.
          providerConfigs: { key: config.providers.configKey },
        }),

        // Authentication for every route: see gateway/auth.guard.ts.
        GatewayModule,
        HealthModule,
        // Feature modules: they get a verified tenant through @Tenant(), never a credential.
        AccountModule,
        EndUsersModule,
        TemplatesModule,
        NotificationsModule,
      ],
      providers: [
        // APP_FILTER (rather than app.useGlobalFilters in main.ts) so Nest creates the filter
        // with dependency injection (it needs the logger), and so tests, which build the app
        // from this module and never run main.ts, get the same error format as production.
        { provide: APP_FILTER, useClass: ProblemDetailsFilter },
      ],
    };
  }
}
