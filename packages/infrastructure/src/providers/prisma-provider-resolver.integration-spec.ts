/**
 * PrismaProviderResolver against a real Postgres: the row it picks (tenant, channel, enabled,
 * priority) and how each kind of unusable row comes back. Real SQL matters here: the ordering
 * and filters are the behaviour, and a fake would only repeat our assumptions about them.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import {
  Channel,
  type JsonObject,
  type NotificationProvider,
  toOrganizationId,
} from '@notifyx/core';
import { describe, expect, it } from 'vitest';
import { openTestDatabase } from '../../test/test-database.js';
import { ProviderConfigCipher } from '../crypto/provider-config-cipher.js';
import { DEMO_IDS, seedDemoData } from '../database/demo-data.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import { MockSmsProvider } from './mock-providers.js';
import { PrismaProviderResolver } from './prisma-provider-resolver.js';
import { PROVIDER_TYPES, type ProviderType } from './provider-types.js';
import { SmtpEmailProvider } from './smtp-email-provider.js';

const acme = toOrganizationId(DEMO_IDS.acme);
const globex = toOrganizationId(DEMO_IDS.globex);
const cipher = newCipher();
const mailpit = { host: '127.0.0.1', port: 1025, secure: false, from: 'app@acme.example' };

function newCipher(): ProviderConfigCipher {
  return new ProviderConfigCipher({ version: 1, key: new Uint8Array(randomBytes(32)) });
}

interface ConfigRow {
  organizationId?: string;
  channel?: Channel;
  type?: string;
  priority?: number;
  enabled?: boolean;
  settings?: JsonObject;
  /** Encrypt with this instead (a different key). */
  encryptWith?: ProviderConfigCipher;
}

async function insertConfig(prisma: PrismaClient, config: ConfigRow = {}): Promise<void> {
  const row = {
    organizationId: config.organizationId ?? DEMO_IDS.acme,
    channel: config.channel ?? Channel.EMAIL,
    type: config.type ?? 'smtp',
  };
  await prisma.providerConfig.create({
    data: {
      id: randomUUID(),
      ...row,
      priority: config.priority ?? 1,
      enabled: config.enabled ?? true,
      configEncrypted: (config.encryptWith ?? cipher).encrypt(config.settings ?? mailpit, row),
    },
  });
}

async function setUp(): Promise<{ prisma: PrismaClient; resolver: PrismaProviderResolver }> {
  const prisma = await openTestDatabase();
  await seedDemoData(prisma);
  return { prisma, resolver: new PrismaProviderResolver(prisma, cipher) };
}

describe('PrismaProviderResolver', () => {
  it("builds the tenant's adapter from its decrypted settings", async () => {
    const { prisma, resolver } = await setUp();
    await insertConfig(prisma);
    await insertConfig(prisma, {
      channel: Channel.SMS,
      type: 'mock_sms',
      settings: { from: '+15550109999' },
    });

    const email = await resolver.resolve(acme, Channel.EMAIL);
    const sms = await resolver.resolve(acme, Channel.SMS);

    expect(email.ok && email.provider).toBeInstanceOf(SmtpEmailProvider);
    expect(sms.ok && sms.provider).toBeInstanceOf(MockSmsProvider);
  });

  it("never hands one tenant another tenant's provider", async () => {
    const { prisma, resolver } = await setUp();
    await insertConfig(prisma, { organizationId: DEMO_IDS.acme });

    await expect(resolver.resolve(globex, Channel.EMAIL)).resolves.toEqual({
      ok: false,
      retryable: false,
      errorCode: 'no_provider_configured',
      detail: 'No enabled email provider is configured',
    });
  });

  it('picks the lowest priority number among the enabled rows', async () => {
    const { prisma, resolver } = await setUp();
    // Priority 1 is disabled, 2 is the one to pick, 3 comes after it. If ordering or the
    // enabled filter were missing, the wrong row's settings (which are invalid) would be used.
    await insertConfig(prisma, { priority: 1, enabled: false, settings: { broken: true } });
    await insertConfig(prisma, { priority: 3, settings: { broken: true } });
    await insertConfig(prisma, { priority: 2 });

    const resolution = await resolver.resolve(acme, Channel.EMAIL);

    expect(resolution.ok).toBe(true);
  });

  it('treats only disabled rows as no provider', async () => {
    const { prisma, resolver } = await setUp();
    await insertConfig(prisma, { enabled: false });

    await expect(resolver.resolve(acme, Channel.EMAIL)).resolves.toMatchObject({
      ok: false,
      errorCode: 'no_provider_configured',
    });
  });

  it('fails RETRYABLY when the key cannot decrypt the row (a deploy can fix that)', async () => {
    const { prisma, resolver } = await setUp();
    await insertConfig(prisma, { encryptWith: newCipher() });

    await expect(resolver.resolve(acme, Channel.EMAIL)).resolves.toEqual({
      ok: false,
      retryable: true,
      errorCode: 'provider_config_unreadable',
      detail: 'Provider settings could not be decrypted: authentication_failed',
    });
  });

  it("refuses a blob copied into another tenant's row (it is bound to its own row)", async () => {
    const { prisma, resolver } = await setUp();
    await insertConfig(prisma, { organizationId: DEMO_IDS.acme });
    const acmeRow = await prisma.providerConfig.findFirstOrThrow();
    await prisma.providerConfig.create({
      data: { ...acmeRow, id: randomUUID(), organizationId: DEMO_IDS.globex },
    });

    await expect(resolver.resolve(globex, Channel.EMAIL)).resolves.toMatchObject({
      ok: false,
      errorCode: 'provider_config_unreadable',
    });
  });

  it('fails permanently for invalid settings, naming the field but not its value', async () => {
    const { prisma, resolver } = await setUp();
    await insertConfig(prisma, { settings: { ...mailpit, port: 'p4ssw0rd-like' } });

    const resolution = await resolver.resolve(acme, Channel.EMAIL);

    expect(resolution).toEqual({
      ok: false,
      retryable: false,
      errorCode: 'provider_config_invalid',
      detail: 'Settings for "smtp" are invalid: port: invalid_type',
    });
  });

  it('fails permanently for a type no adapter is registered for', async () => {
    const { prisma, resolver } = await setUp();
    await insertConfig(prisma, { type: 'carrier_pigeon' });

    await expect(resolver.resolve(acme, Channel.EMAIL)).resolves.toEqual({
      ok: false,
      retryable: false,
      errorCode: 'provider_config_invalid',
      detail: 'Unknown provider type "carrier_pigeon"',
    });
  });

  it('fails permanently for a type filed under the wrong channel', async () => {
    const { prisma, resolver } = await setUp();
    await insertConfig(prisma, { channel: Channel.SMS, type: 'smtp' });

    await expect(resolver.resolve(acme, Channel.SMS)).resolves.toMatchObject({
      ok: false,
      retryable: false,
      errorCode: 'provider_config_invalid',
      detail: 'Provider type "smtp" delivers email, not sms',
    });
  });

  it('serves a new provider type added only to the registry (Open/Closed)', async () => {
    const { prisma } = await setUp();
    const providerB: NotificationProvider = {
      name: 'provider_b',
      channel: Channel.EMAIL,
      send: () => Promise.resolve({ ok: true, providerMessageId: 'b-1' }),
    };
    const providerBType: ProviderType = {
      channel: Channel.EMAIL,
      build: () => ({ ok: true, provider: providerB }),
    };
    const resolver = new PrismaProviderResolver(
      prisma,
      cipher,
      new Map([...PROVIDER_TYPES, ['provider_b', providerBType]]),
    );
    await insertConfig(prisma, { type: 'provider_b', settings: {} });

    await expect(resolver.resolve(acme, Channel.EMAIL)).resolves.toEqual({
      ok: true,
      provider: providerB,
    });
  });
});
