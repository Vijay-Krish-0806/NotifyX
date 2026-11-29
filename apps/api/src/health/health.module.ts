import { Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { APP_CONFIG } from '../config/app-config.module.js';
import type { AppConfig } from '../config/config.schema.js';
import { InfrastructureModule } from '../infrastructure/infrastructure.module.js';
import { DependencyChecks } from './dependency-checks.js';
import { HealthController } from './health.controller.js';

/**
 * A Nest module groups related controllers and providers into one unit. The class body is
 * empty on purpose: the @Module() decorator carries all the information.
 */
@Module({
  imports: [
    TerminusModule.forRootAsync({
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => ({
        // The drain: on SIGTERM, Terminus flips readiness to 503 "shutting_down" and then
        // waits this long before Nest closes the HTTP server. The load balancer sees the 503
        // on its next probe and stops sending traffic, while requests already on their way
        // are still served. Applies to SIGTERM only, so Ctrl+C (SIGINT) in dev stops at once.
        gracefulShutdownTimeoutMs: config.shutdown.drainMs,
        // DependencyChecks already logs failures, once per state change and without noise.
        // Terminus's own logger would add an error line on every failed probe.
        logger: false,
      }),
    }),
    InfrastructureModule,
  ],
  controllers: [HealthController],
  providers: [DependencyChecks],
})
export class HealthModule {}
