import { type DynamicModule, Module } from '@nestjs/common';
import { InfrastructureModule } from '@notifyx/infrastructure';
import { LoggerModule } from 'nestjs-pino';
import type { WorkerConfig } from './config/config.schema.js';
import { WorkerConfigModule } from './config/worker-config.module.js';
import { DependencyMonitor } from './monitoring/dependency-monitor.js';

// Shows up in broker logs and metrics, so you can tell the worker's connections from the API's.
const KAFKA_CLIENT_ID = 'notifyx-worker';

/**
 * The worker's composition root, the counterpart of the API's AppModule. Same building blocks
 * (validated config, JSON logging, shared infrastructure clients), but no HTTP: no controllers,
 * no request logging, no health endpoints. M5 adds the outbox relay and consumers here.
 */
@Module({})
export class WorkerModule {
  static register(config: WorkerConfig): DynamicModule {
    return {
      module: WorkerModule,
      imports: [
        WorkerConfigModule.forRoot(config),

        // nestjs-pino takes pino's options under `pinoHttp` even without HTTP; in a standalone
        // app its request middleware is simply never installed. `name` is added to every line,
        // so when API and worker logs end up in one place you can filter by process.
        LoggerModule.forRoot({ pinoHttp: { level: config.log.level, name: 'notifyx-worker' } }),

        // Postgres and Kafka only: the outbox relay (M5) needs exactly these two. No `redis`
        // section, so no Redis client is created and nothing tries to connect to it.
        InfrastructureModule.forRoot({
          postgres: { url: config.database.url },
          kafka: { brokers: config.kafka.brokers, clientId: KAFKA_CLIENT_ID },
        }),
      ],
      providers: [DependencyMonitor],
    };
  }
}
