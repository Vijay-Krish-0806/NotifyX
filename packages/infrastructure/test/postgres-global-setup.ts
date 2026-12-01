/**
 * Vitest global setup for the integration tests. It runs once per `pnpm test:integration`,
 * before any test file, and its returned function runs once after all of them.
 *
 * 1. Starts a brand-new Postgres in Docker (Testcontainers). Nothing from your local database
 *    or an earlier run can leak in, and nothing a test writes survives the run.
 * 2. Applies the real migrations to a database named notifyx_template, with the same command
 *    production uses (`prisma migrate deploy`). If a migration is broken, the run stops here.
 * 3. Hands the template's URL to the tests (`provide`). Each test then copies the template into
 *    its own database (see test-database.ts), so tests running in parallel never share rows.
 */
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { TestProject } from 'vitest/node';
import { runPrismaCli } from './prisma-cli.js';

// The same image as infra/docker/docker-compose.yml, so tests run against the Postgres version
// we develop on. Change both together.
const POSTGRES_IMAGE = 'postgres:18.7';
const TEMPLATE_DATABASE = 'notifyx_template';

// Types the value passed from here to the tests through provide() / inject().
declare module 'vitest' {
  export interface ProvidedContext {
    postgresTemplateUrl: string;
  }
}

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const container = await new PostgreSqlContainer(POSTGRES_IMAGE)
    .withDatabase(TEMPLATE_DATABASE)
    .start();
  const templateUrl = container.getConnectionUri();

  // The CLI exits when it is done, so it leaves no connection open to the template. That
  // matters: Postgres refuses to copy a database while anyone is connected to it.
  const migration = await runPrismaCli(['migrate', 'deploy'], templateUrl);
  if (migration.exitCode !== 0) {
    await container.stop();
    throw new Error(`prisma migrate deploy failed on a fresh database:\n${migration.output}`);
  }

  project.provide('postgresTemplateUrl', templateUrl);

  return async () => {
    await container.stop();
  };
}
