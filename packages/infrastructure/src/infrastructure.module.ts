import { type DynamicModule, Module, type Provider, type Type } from '@nestjs/common';
import { INFRASTRUCTURE_OPTIONS, type InfrastructureOptions } from './infrastructure-options.js';
import { KafkaAdminClient } from './kafka-admin.client.js';
import { PostgresClient } from './postgres.client.js';
import { RedisClient } from './redis.client.js';

/**
 * Owns the connections to everything outside the process.
 *
 * Nest creates each client once (providers are singletons by default), so the whole process
 * shares one Postgres pool, one Redis connection and one Kafka client, and each client closes
 * itself at shutdown.
 */
@Module({})
export class InfrastructureModule {
  /**
   * Registers only the clients whose options are given: the worker passes no `redis` section,
   * so no Redis client exists in the worker and nothing tries to connect to Redis.
   *
   * `global: true` lets any module in the app inject these clients without importing this
   * module again. That suits process-wide resources like connection pools; registering the
   * module a second time would create a second pool.
   */
  static forRoot(options: InfrastructureOptions): DynamicModule {
    const clients: Type[] = [
      ...(options.postgres ? [PostgresClient] : []),
      ...(options.redis ? [RedisClient] : []),
      ...(options.kafka ? [KafkaAdminClient] : []),
    ];
    const optionsProvider: Provider = { provide: INFRASTRUCTURE_OPTIONS, useValue: options };

    return {
      module: InfrastructureModule,
      global: true,
      providers: [optionsProvider, ...clients],
      exports: clients,
    };
  }
}
