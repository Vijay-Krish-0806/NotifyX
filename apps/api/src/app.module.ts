import { type DynamicModule, Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { APP_CONFIG, AppConfigModule } from './config/app-config.module.js';
import type { AppConfig } from './config/config.schema.js';
import { HealthModule } from './health/health.module.js';
import { buildLoggerParams } from './logging/logger-params.js';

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

        HealthModule,
      ],
    };
  }
}
