/**
 * Prisma CLI configuration (Prisma ORM 7). The CLI reads this file for every command:
 * generate, migrate, studio.
 *
 * Prisma 7 does not load .env by itself. The repo's db:* scripts run with
 * `pnpm --env-file=.env`, so DATABASE_URL is already in the environment here, the same way the
 * apps receive it.
 */
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    // Run by `prisma db seed`. tsx runs TypeScript directly; plain Node cannot run the generated
    // client's source, which imports './enums.js' while the file on disk is enums.ts.
    seed: 'tsx src/database/seed.ts',
  },
  datasource: {
    // Not Prisma's env('DATABASE_URL'): that throws when the variable is missing, even for
    // `prisma generate`, which never connects. CI generates the client without any database
    // (postinstall), so a missing URL must only fail the commands that actually connect.
    url: process.env.DATABASE_URL ?? '',
  },
});
