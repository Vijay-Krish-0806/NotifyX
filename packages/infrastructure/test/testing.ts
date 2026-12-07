/**
 * Test helpers other packages may use: `@notifyx/infrastructure/testing`.
 *
 * The API's integration tests need the same throwaway Postgres as this package's own (a fresh,
 * migrated database per test file). Exporting the helper here, instead of a second copy in
 * apps/api, keeps one definition of "a test database": change how it is made once, and every
 * package's tests follow.
 *
 * For tests only. Nothing in src/ imports it, and the "./testing" export points at this
 * TypeScript file, which only Vitest (through an alias) ever loads.
 */

// Brings the global setup's `ProvidedContext` declaration (postgresTemplateUrl) into every
// program that imports this file; without it, inject('postgresTemplateUrl') does not typecheck
// outside this package. Type-only: the setup's code is not run by this import.
import type {} from './postgres-global-setup.js';

export { createTestDatabase } from './test-database.js';
