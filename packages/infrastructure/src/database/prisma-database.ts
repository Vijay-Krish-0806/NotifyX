/**
 * The process's one Prisma Client, owned by Nest so it is created once and closed at shutdown.
 *
 * One per process for the same reason as PostgresClient: the client owns a connection pool, and
 * a client per request would open new connections each time and soon hit Postgres's connection
 * limit. Creating it does not connect; the first query does. So an app that never queries
 * (the worker until M5) opens no connection.
 *
 * Note: the process then has two pools, this one and PostgresClient's (used by the readiness
 * check). Both are small and lazy; merging them is possible later if connection count matters.
 */
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import type { PrismaClient } from '../generated/prisma/client.js';
import {
  INFRASTRUCTURE_OPTIONS,
  type InfrastructureOptions,
  requireSection,
} from '../infrastructure-options.js';
import { createPrismaClient } from './prisma-client.js';

@Injectable()
export class PrismaDatabase implements OnApplicationShutdown {
  readonly client: PrismaClient;

  constructor(@Inject(INFRASTRUCTURE_OPTIONS) options: InfrastructureOptions) {
    this.client = createPrismaClient(requireSection(options.postgres, 'postgres').url);
  }

  /** Runs after in-flight requests have finished (see PostgresClient), then closes the pool. */
  async onApplicationShutdown(): Promise<void> {
    await this.client.$disconnect();
  }
}
