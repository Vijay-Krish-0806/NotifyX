import { Module } from '@nestjs/common';
import { KafkaAdminClient } from './kafka-admin.client.js';
import { PostgresClient } from './postgres.client.js';
import { RedisClient } from './redis.client.js';

/**
 * Owns the connections to everything outside the process. Nest creates each client once
 * (providers are singletons by default), so every module that imports this one shares the
 * same pool and connections, and each client closes itself at shutdown.
 */
@Module({
  providers: [PostgresClient, RedisClient, KafkaAdminClient],
  exports: [PostgresClient, RedisClient, KafkaAdminClient],
})
export class InfrastructureModule {}
