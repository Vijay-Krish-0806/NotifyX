import { type DynamicModule, Module, type Provider, type Type } from '@nestjs/common';
import { Argon2idPasswordHasher } from './argon2id-password-hasher.js';
import {
  PROVIDER_CONFIG_KEY_VERSION,
  ProviderConfigCipher,
} from './crypto/provider-config-cipher.js';
import { PrismaDatabase } from './database/prisma-database.js';
import { PrismaUnitOfWork } from './database/prisma-unit-of-work.js';
import { INFRASTRUCTURE_OPTIONS, type InfrastructureOptions } from './infrastructure-options.js';
import { KafkaAdminClient } from './kafka-admin.client.js';
import {
  CLOCK,
  ID_GENERATOR,
  PASSWORD_HASHER,
  PROVIDER_RESOLVER,
  TEMPLATE_RENDERER,
  UNIT_OF_WORK,
} from './port-tokens.js';
import { PostgresClient } from './postgres.client.js';
import { PrismaProviderResolver } from './providers/prisma-provider-resolver.js';
import { RedisClient } from './redis.client.js';
import { SystemClock } from './system-clock.js';
import { MustacheTemplateRenderer } from './templating/mustache-template-renderer.js';
import { UuidV7IdGenerator } from './uuid-v7-id-generator.js';

/**
 * Owns the connections to everything outside the process, and the core ports built on them.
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
    // The configs live in Postgres: a resolver without a database could only fail every send.
    // Thrown at boot, where the wiring mistake is obvious, not on the first notification.
    if (options.providerConfigs && !options.postgres) {
      throw new Error('Infrastructure options: "providerConfigs" needs the "postgres" section');
    }
    const clients: Type[] = [
      ...(options.postgres ? [PostgresClient, PrismaDatabase] : []),
      ...(options.redis ? [RedisClient] : []),
      ...(options.kafka ? [KafkaAdminClient] : []),
    ];
    // Core ports, provided under the tokens in port-tokens.ts. The Unit of Work needs the
    // database; the others are plain in-process adapters.
    const ports: Provider[] = [
      ...(options.postgres
        ? [
            {
              provide: UNIT_OF_WORK,
              inject: [PrismaDatabase],
              useFactory: (database: PrismaDatabase) => new PrismaUnitOfWork(database.client),
            },
          ]
        : []),
      ...(options.providerConfigs ? [providerResolver(options.providerConfigs.key)] : []),
      { provide: PASSWORD_HASHER, useValue: new Argon2idPasswordHasher() },
      { provide: ID_GENERATOR, useValue: new UuidV7IdGenerator() },
      { provide: CLOCK, useValue: new SystemClock() },
      // Stateless (each render makes its own writer), so one instance serves every request.
      { provide: TEMPLATE_RENDERER, useValue: new MustacheTemplateRenderer() },
    ];
    const optionsProvider: Provider = { provide: INFRASTRUCTURE_OPTIONS, useValue: options };

    return {
      module: InfrastructureModule,
      global: true,
      providers: [optionsProvider, ...clients, ...ports],
      exports: [
        ...clients,
        ...(options.postgres ? [UNIT_OF_WORK] : []),
        ...(options.providerConfigs ? [PROVIDER_RESOLVER] : []),
        PASSWORD_HASHER,
        ID_GENERATOR,
        CLOCK,
        TEMPLATE_RENDERER,
      ],
    };
  }
}

/**
 * The ProviderResolver: reads a tenant's provider row, decrypts it with this key, builds the
 * adapter. The key goes straight into the cipher and is never kept anywhere else, so no other
 * provider in the container can read it, and nothing that logs the options can print it.
 */
function providerResolver(key: Uint8Array): Provider {
  const cipher = new ProviderConfigCipher({ version: PROVIDER_CONFIG_KEY_VERSION, key });
  return {
    provide: PROVIDER_RESOLVER,
    inject: [PrismaDatabase],
    useFactory: (database: PrismaDatabase) => new PrismaProviderResolver(database.client, cipher),
  };
}
