import { defineConfig } from 'vitest/config';

/**
 * Integration tests: real Postgres in Docker (Testcontainers). Run with `pnpm test:integration`.
 * Kept out of `pnpm test` on purpose, so the everyday unit tests stay fast and need no Docker.
 *
 * Files are named *.integration-spec.ts, which the unit-test patterns (*.spec.ts) never match.
 */
export default defineConfig({
  test: {
    include: ['src/**/*.integration-spec.ts'],
    globalSetup: ['./test/postgres-global-setup.ts'],
    // Real I/O: creating a database or running the Prisma CLI takes seconds on a cold CI runner,
    // far beyond the 5-second default that suits pure unit tests.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
