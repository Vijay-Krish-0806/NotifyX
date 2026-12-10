/**
 * Seed command: loads the demo data (demo-data.ts) into the database in DATABASE_URL.
 *
 * Run it with `pnpm db:seed` (it goes through `prisma db seed`, configured in
 * prisma.config.ts). Safe to run again: see demo-data.ts for why.
 */
import { z } from 'zod';
import { seedDemoData, seedDemoProviderConfigs } from './demo-data.js';
import { createPrismaClient } from './prisma-client.js';
import {
  PROVIDER_CONFIG_KEY_VERSION,
  ProviderConfigCipher,
} from '../crypto/provider-config-cipher.js';
import { databaseUrlSetting, providerConfigKeySetting } from '../settings.js';

const environmentSchema = z.object({
  DATABASE_URL: databaseUrlSetting,
  // Encrypts the demo provider configs. The API (M4 step 4) must use the same key to read them.
  PROVIDER_CONFIG_KEY: providerConfigKeySetting,
  // Not 'production': the upserts reset rows to demo values, which would overwrite real data.
  NODE_ENV: z.enum(['development', 'test']),
});

/** Reads and checks the environment. Reports which variable is wrong, never its value. */
function readEnvironment(): z.infer<typeof environmentSchema> {
  const result = environmentSchema.safeParse(process.env);
  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `${issue.path.join('.')}: ${issue.message}`,
    );
    throw new Error(`Seed refused to run:\n  ${problems.join('\n  ')}`);
  }
  return result.data;
}

async function seed(): Promise<void> {
  const environment = readEnvironment();
  const prisma = createPrismaClient(environment.DATABASE_URL);

  try {
    await seedDemoData(prisma);
    await seedDemoProviderConfigs(
      prisma,
      new ProviderConfigCipher({
        version: PROVIDER_CONFIG_KEY_VERSION,
        key: environment.PROVIDER_CONFIG_KEY,
      }),
    );
    console.log(
      'Seeded: 2 organizations, 3 end users, 2 templates with 1 version each, 2 provider configs.',
    );
  } finally {
    // Close the pool, or Node keeps running with idle connections open.
    await prisma.$disconnect();
  }
}

try {
  await seed();
} catch (error) {
  // The message only: a database error object can carry connection details.
  console.error(error instanceof Error ? error.message : 'Seed failed');
  process.exitCode = 1;
}
