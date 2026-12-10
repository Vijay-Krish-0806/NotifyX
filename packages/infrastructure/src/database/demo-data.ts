/**
 * The demo data itself: two tenants, three recipients and Acme's 'order-shipped' templates.
 *
 * Kept apart from seed.ts (the command-line entry point) so integration tests can load exactly
 * the same data into their own throwaway database and check that loading it twice changes
 * nothing. Both files are development tools and are excluded from the package build.
 *
 * Idempotent: every row has a fixed ID, and each write is an upsert ("insert this row, or if a
 * row with this ID exists, set it back to these values"). A second run neither duplicates
 * anything nor fails, and it repairs demo data someone edited by hand.
 *
 * What it does NOT create, on purpose:
 * - members and api_keys: they need argon2 hashing, built in M3;
 * - provider_configs: their settings must be encrypted with PROVIDER_CONFIG_KEY, which only
 *   the seed command has; seedDemoProviderConfigs below takes the cipher and is called separately;
 * - notifications, deliveries and their events: a delivery's status may only come from the
 *   state machine (hard rule 5), so they are created by real sends, never inserted here.
 */
import { Channel, type JsonObject } from '@notifyx/core';
import type { ProviderConfigCipher } from '../crypto/provider-config-cipher.js';
import type { PrismaClient } from '../generated/prisma/client.js';

// Fixed IDs (valid UUIDv7 layout) so every run targets the same rows. The last digits make
// them easy to recognise in psql: ...0a01 is the first Acme row.
export const DEMO_IDS = {
  acme: '019ad000-0000-7000-8000-000000000a00',
  globex: '019ad000-0000-7000-8000-000000000b00',
  asha: '019ad000-0000-7000-8000-000000000a01',
  ravi: '019ad000-0000-7000-8000-000000000a02',
  globexUser: '019ad000-0000-7000-8000-000000000b01',
  orderShippedEmail: '019ad000-0000-7000-8000-000000000a11',
  orderShippedEmailV1: '019ad000-0000-7000-8000-000000000a12',
  orderShippedSms: '019ad000-0000-7000-8000-000000000a21',
  orderShippedSmsV1: '019ad000-0000-7000-8000-000000000a22',
  acmeEmailProvider: '019ad000-0000-7000-8000-000000000a31',
  acmeSmsProvider: '019ad000-0000-7000-8000-000000000a32',
} as const;

export async function seedDemoData(prisma: PrismaClient): Promise<void> {
  // One transaction: if any write fails, none of them stay, so a failed seed never leaves a
  // half-seeded database behind.
  await prisma.$transaction(async (transaction) => {
    // Two tenants. Globex exists so isolation can be tried by hand: Acme's data must never
    // show up when acting as Globex.
    for (const organization of [
      { id: DEMO_IDS.acme, name: 'Acme Shop', plan: 'pro' as const },
      { id: DEMO_IDS.globex, name: 'Globex', plan: 'free' as const },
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
        id: DEMO_IDS.asha,
        organizationId: DEMO_IDS.acme,
        externalId: 'user-42',
        email: 'asha@example.com',
        phone: '+15550000042',
        locale: 'en',
        timezone: 'Asia/Kolkata',
      },
      {
        id: DEMO_IDS.ravi,
        organizationId: DEMO_IDS.acme,
        externalId: 'user-43',
        email: 'ravi@example.com',
        phone: null,
        locale: 'en',
        timezone: 'Europe/London',
      },
      {
        id: DEMO_IDS.globexUser,
        organizationId: DEMO_IDS.globex,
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
        template: { id: DEMO_IDS.orderShippedEmail, channel: 'email' as const },
        version: {
          id: DEMO_IDS.orderShippedEmailV1,
          subject: 'Your order {{orderId}} is on its way',
          body: 'Hi {{name}}, good news: order {{orderId}} has shipped.',
        },
      },
      {
        template: { id: DEMO_IDS.orderShippedSms, channel: 'sms' as const },
        version: {
          id: DEMO_IDS.orderShippedSmsV1,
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
        create: { id: template.id, organizationId: DEMO_IDS.acme, ...templateValues },
        update: templateValues,
      });
      await transaction.templateVersion.upsert({
        where: { id: version.id },
        create: {
          ...version,
          organizationId: DEMO_IDS.acme,
          templateId: template.id,
          version: 1,
        },
        // Template versions are immutable (plan Section 6): an existing one is left exactly
        // as it is, never "reset". Changing its text means adding version 2.
        update: {},
      });
    }
  });
}

/**
 * Acme's providers: email through the local Mailpit (no login, no TLS), and SMS through the mock
 * provider (providers/mock-providers.ts; its magic numbers make failures easy to demo). Neither
 * holds a secret, but both are stored encrypted like every config, so there is one way to read a
 * provider_configs row, not two.
 * Globex gets none on purpose: it is the tenant whose sends fail with no_provider_configured.
 *
 * Re-encrypted on every run (a new random IV each time), so the stored bytes change while the
 * settings stay the same. That is expected: the seed is still idempotent in what it MEANS.
 */
export async function seedDemoProviderConfigs(
  prisma: PrismaClient,
  cipher: ProviderConfigCipher,
): Promise<void> {
  const configs: {
    row: { id: string; organizationId: string; channel: Channel; type: string };
    settings: JsonObject;
  }[] = [
    {
      row: {
        id: DEMO_IDS.acmeEmailProvider,
        organizationId: DEMO_IDS.acme,
        channel: Channel.EMAIL,
        type: 'smtp',
      },
      settings: {
        host: '127.0.0.1',
        port: 1025,
        secure: false,
        from: 'notifications@acme.example',
      },
    },
    {
      row: {
        id: DEMO_IDS.acmeSmsProvider,
        organizationId: DEMO_IDS.acme,
        channel: Channel.SMS,
        type: 'mock_sms',
      },
      settings: { from: '+15550109999' },
    },
  ];
  for (const { row, settings } of configs) {
    const values = { priority: 1, enabled: true, configEncrypted: cipher.encrypt(settings, row) };
    await prisma.providerConfig.upsert({
      where: { id: row.id },
      create: { ...row, ...values },
      // The row's identity (tenant, channel, type) is what the blob is bound to, so only the
      // values are reset; a row never changes tenant.
      update: values,
    });
  }
}
