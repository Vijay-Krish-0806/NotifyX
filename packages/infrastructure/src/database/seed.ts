/**
 * Seed script: fills a local database with the same small set of demo data every time.
 *
 * Run it with `pnpm db:seed` (it goes through `prisma db seed`, configured in
 * prisma.config.ts). It is a development tool, so it is excluded from the package build.
 *
 * Idempotent: run it once or ten times, the database ends up the same. Every row has a fixed
 * ID, and each write is an upsert: "insert this row, or if a row with this ID exists, set it
 * back to these values". So a second run neither duplicates anything nor fails, and it also
 * repairs demo data someone edited by hand.
 *
 * What it does NOT seed, on purpose:
 * - members and api_keys: they need argon2 hashing, built in M3;
 * - provider_configs: their credentials must be AES-encrypted with a key from env (M4);
 * - notifications, deliveries and their events: a delivery's status may only come from the
 *   state machine (hard rule 5), so they are created by real sends, never inserted here.
 */
import { z } from 'zod';
import { createPrismaClient } from './prisma-client.js';
import { databaseUrlSetting } from '../settings.js';

const environmentSchema = z.object({
  DATABASE_URL: databaseUrlSetting,
  // Not 'production': the upserts reset rows to demo values, which would overwrite real data.
  NODE_ENV: z.enum(['development', 'test']),
});

// Fixed IDs (valid UUIDv7 layout) so every run targets the same rows. The last digits make
// them easy to recognise in psql: ...0a01 is the first Acme row.
const ID = {
  acme: '019ad000-0000-7000-8000-000000000a00',
  globex: '019ad000-0000-7000-8000-000000000b00',
  asha: '019ad000-0000-7000-8000-000000000a01',
  ravi: '019ad000-0000-7000-8000-000000000a02',
  globexUser: '019ad000-0000-7000-8000-000000000b01',
  orderShippedEmail: '019ad000-0000-7000-8000-000000000a11',
  orderShippedEmailV1: '019ad000-0000-7000-8000-000000000a12',
  orderShippedSms: '019ad000-0000-7000-8000-000000000a21',
  orderShippedSmsV1: '019ad000-0000-7000-8000-000000000a22',
} as const;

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
    // One transaction: if any write fails, none of them stay, so a failed seed never leaves a
    // half-seeded database behind.
    await prisma.$transaction(async (transaction) => {
      // Two tenants. Globex exists so isolation can be tried by hand: Acme's data must never
      // show up when acting as Globex.
      for (const organization of [
        { id: ID.acme, name: 'Acme Shop', plan: 'pro' as const },
        { id: ID.globex, name: 'Globex', plan: 'free' as const },
      ]) {
        await transaction.organization.upsert({
          where: { id: organization.id },
          create: organization,
          update: { name: organization.name, plan: organization.plan },
        });
      }

      // Recipients. Asha (Acme) and Globex's user share the external ID 'user-42' on purpose:
      // it is unique per tenant, not globally, so both rows are allowed.
      for (const endUser of [
        {
          id: ID.asha,
          organizationId: ID.acme,
          externalId: 'user-42',
          email: 'asha@example.com',
          phone: '+15550000042',
          locale: 'en',
          timezone: 'Asia/Kolkata',
        },
        {
          id: ID.ravi,
          organizationId: ID.acme,
          externalId: 'user-43',
          email: 'ravi@example.com',
          phone: null,
          locale: 'en',
          timezone: 'Europe/London',
        },
        {
          id: ID.globexUser,
          organizationId: ID.globex,
          externalId: 'user-42',
          email: 'user42@globex.example',
          phone: null,
          locale: 'de',
          timezone: 'Europe/Berlin',
        },
      ]) {
        const { id, organizationId, ...details } = endUser;
        await transaction.endUser.upsert({
          where: { id },
          create: { id, organizationId, ...details },
          // organizationId is left out of `update` on purpose: a row never moves to another tenant.
          update: details,
        });
      }

      // Acme's 'order-shipped' event, on two channels. {{name}} and {{orderId}} are filled from
      // each request's payload when the message is rendered (M4).
      const templates = [
        {
          template: { id: ID.orderShippedEmail, channel: 'email' as const },
          version: {
            id: ID.orderShippedEmailV1,
            subject: 'Your order {{orderId}} is on its way',
            body: 'Hi {{name}}, good news: order {{orderId}} has shipped.',
          },
        },
        {
          template: { id: ID.orderShippedSms, channel: 'sms' as const },
          version: {
            id: ID.orderShippedSmsV1,
            subject: null,
            body: 'Acme: order {{orderId}} has shipped.',
          },
        },
      ];
      for (const { template, version } of templates) {
        const templateValues = {
          key: 'order-shipped',
          channel: template.channel,
          category: 'transactional',
          currentVersion: 1,
        };
        await transaction.template.upsert({
          where: { id: template.id },
          create: { id: template.id, organizationId: ID.acme, ...templateValues },
          update: templateValues,
        });
        await transaction.templateVersion.upsert({
          where: { id: version.id },
          create: {
            ...version,
            organizationId: ID.acme,
            templateId: template.id,
            version: 1,
          },
          // Template versions are immutable (plan Section 6): an existing one is left exactly
          // as it is, never "reset". Changing its text means adding version 2.
          update: {},
        });
      }
    });

    console.log('Seeded: 2 organizations, 3 end users, 2 templates with 1 version each.');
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
