/**
 * Creates a Prisma Client connected to Postgres through the `pg` driver.
 *
 * Prisma 7 no longer ships its own network engine for queries: it talks to the database through
 * a "driver adapter", here @prisma/adapter-pg, which runs on the same `pg` driver the readiness
 * check already uses. The adapter owns a `pg` connection pool, so the pool settings go here.
 *
 * Used by the seed script now, and by the repository adapters in M2 step 7.
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { CONNECT_TIMEOUT_MS } from '../connection-timeouts.js';
import { PrismaClient } from '../generated/prisma/client.js';

export function createPrismaClient(databaseUrl: string): PrismaClient {
  const adapter = new PrismaPg({
    connectionString: databaseUrl,
    // Prisma 7 changed the adapter's default to 0, which means "wait forever" for a connection.
    // With an unreachable database every query would then hang instead of failing.
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
  });
  return new PrismaClient({ adapter });
}
