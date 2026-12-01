import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/**
 * Integration tests: real Postgres in Docker (Testcontainers). Run with `pnpm test:integration`.
 * Kept out of `pnpm test` on purpose, so the everyday unit tests stay fast and need no Docker.
 *
 * Files are named *.integration-spec.ts, which the unit-test patterns (*.spec.ts) never match.
 */
export default defineConfig({
  resolve: {
    alias: {
      // At runtime Node loads core's compiled dist/. Tests use its TypeScript source instead, so
      // they run the current code and need no build first (the CI job does not build).
      '@notifyx/core': fileURLToPath(new URL('../core/src/index.ts', import.meta.url)),
    },
  },
  test: {
    include: ['src/**/*.integration-spec.ts'],
    globalSetup: ['./test/postgres-global-setup.ts'],
    // Real I/O: creating a database or running the Prisma CLI takes seconds on a cold CI runner,
    // far beyond the 5-second default that suits pure unit tests.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
