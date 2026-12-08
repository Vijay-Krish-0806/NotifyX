import { fileURLToPath } from 'node:url';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

const source = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

/**
 * The API's integration tests: the real app on a real Postgres in Docker (Testcontainers).
 * Run with `pnpm test:integration`; kept out of `pnpm test` so everyday tests need no Docker.
 *
 * It reuses the infrastructure package's global setup, so the API's tests get the same thing:
 * one container per run, migrated once with `prisma migrate deploy`, and a fresh copy of the
 * migrated database per test file.
 */
export default defineConfig({
  // SWC, like vitest.config.ts: Nest's dependency injection needs the decorator metadata.
  plugins: [swc.vite({ module: { type: 'es6' } })],
  resolve: {
    // An array, not an object, because ORDER matters: a plain '@notifyx/infrastructure' alias
    // also matches '@notifyx/infrastructure/testing' (prefix match) and would turn it into
    // '.../src/index.ts/testing'. The first matching entry wins, so the longer one goes first.
    alias: [
      {
        find: '@notifyx/infrastructure/testing',
        replacement: source('../../packages/infrastructure/test/testing.ts'),
      },
      {
        find: '@notifyx/infrastructure',
        replacement: source('../../packages/infrastructure/src/index.ts'),
      },
      { find: '@notifyx/contracts', replacement: source('../../packages/contracts/src/index.ts') },
      { find: '@notifyx/core', replacement: source('../../packages/core/src/index.ts') },
    ],
  },
  test: {
    include: ['test/**/*.integration-spec.ts'],
    globalSetup: ['../../packages/infrastructure/test/postgres-global-setup.ts'],
    // Real I/O on a possibly cold CI runner: container start, migrations, the app's startup.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
