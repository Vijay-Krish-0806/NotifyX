/**
 * Gives each integration test its own, already-migrated Postgres database.
 *
 * Why one database per test: Vitest runs test files in parallel, and a test that counts rows or
 * expects a unique key to be free must not see another test's rows. Deleting rows between tests
 * does not help when two files run at the same moment, and wrapping each test in a rolled-back
 * transaction would make it impossible to test real commits (the Unit of Work in M2 step 7).
 *
 * Why it is cheap: `CREATE DATABASE ... TEMPLATE` copies the already-migrated template database
 * file by file inside Postgres, in milliseconds, instead of re-running every migration.
 * The copies are never dropped: the whole container is thrown away when the run ends.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { inject, onTestFinished } from 'vitest';
import { CONNECT_TIMEOUT_MS } from '../src/connection-timeouts.js';
import { createPrismaClient } from '../src/database/prisma-client.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';

/** Creates a fresh copy of the migrated template database and returns its URL. */
export async function createTestDatabase(): Promise<string> {
  const templateUrl = new URL(inject('postgresTemplateUrl'));
  const templateName = templateUrl.pathname.slice(1);
  const databaseName = `test_${randomUUID().replaceAll('-', '')}`;

  // CREATE DATABASE cannot run while connected to the database being copied, so connect to the
  // server's built-in 'postgres' database to issue it.
  const adminUrl = new URL(templateUrl);
  adminUrl.pathname = '/postgres';
  const admin = new pg.Client({
    connectionString: adminUrl.toString(),
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
  });
  await admin.connect();
  try {
    // Database names cannot be query parameters ($1). Both names come from this file (a UUID
    // and the template's own name), never from outside input, so quoting them is safe here.
    await admin.query(`CREATE DATABASE "${databaseName}" TEMPLATE "${templateName}"`);
  } finally {
    await admin.end();
  }

  const databaseUrl = new URL(templateUrl);
  databaseUrl.pathname = `/${databaseName}`;
  return databaseUrl.toString();
}

/**
 * A Prisma Client on a fresh test database, disconnected automatically when the current test
 * finishes. Without the disconnect, each test would leave an open connection pool behind and
 * the run would slowly exhaust the server's connection limit.
 */
export async function openTestDatabase(): Promise<PrismaClient> {
  const prisma = createPrismaClient(await createTestDatabase());
  onTestFinished(async () => {
    await prisma.$disconnect();
  });
  return prisma;
}
