import { type DynamicModule, Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { APP_CONFIG, AppConfigModule } from './config/app-config.module.js';
import type { AppConfig } from './config/config.schema.js';
import { HealthModule } from './health/health.module.js';
import { buildLoggerParams } from './logging/logger-params.js';

@Module({})
export class AppModule {
  /** The composition root: config comes in already validated; everything is wired here. */
  static register(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        AppConfigModule.forRoot(config),
        // Registered once, here only: importing LoggerModule elsewhere logs every request twice.
        LoggerModule.forRootAsync({
          inject: [APP_CONFIG],
          useFactory: (appConfig: AppConfig) => buildLoggerParams(appConfig),
        }),
        HealthModule,
      ],
    };
  }
}
