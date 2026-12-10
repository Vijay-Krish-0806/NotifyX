import { randomBytes } from 'node:crypto';
import { Channel } from '@notifyx/core';
import { describe, expect, it } from 'vitest';
import { openTestDatabase } from '../../test/test-database.js';
import { ProviderConfigCipher } from '../crypto/provider-config-cipher.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import { DEMO_IDS, seedDemoData, seedDemoProviderConfigs } from './demo-data.js';

/** Every row the demo data touches, in a stable order, so two reads can be compared whole. */
async function readDemoRows(prisma: PrismaClient): Promise<unknown> {
  const byId = { orderBy: { id: 'asc' as const } };
  return {
    organizations: await prisma.organization.findMany(byId),
    endUsers: await prisma.endUser.findMany(byId),
    templates: await prisma.template.findMany(byId),
    templateVersions: await prisma.templateVersion.findMany(byId),
  };
}

describe('seedDemoData', () => {
  it('creates two tenants, three end users and two templates with one version each', async () => {
    const prisma = await openTestDatabase();

    await seedDemoData(prisma);

    expect({
      organizations: await prisma.organization.count(),
      endUsers: await prisma.endUser.count(),
      templates: await prisma.template.count(),
      templateVersions: await prisma.templateVersion.count(),
    }).toEqual({ organizations: 2, endUsers: 3, templates: 2, templateVersions: 2 });
  });

  it('changes nothing when it runs a second time', async () => {
    const prisma = await openTestDatabase();
    await seedDemoData(prisma);
    const afterFirstRun = await readDemoRows(prisma);

    await seedDemoData(prisma);

    expect(await readDemoRows(prisma)).toEqual(afterFirstRun);
  });

  it('puts a hand-edited end user back to its demo values', async () => {
    const prisma = await openTestDatabase();
    await seedDemoData(prisma);
    await prisma.endUser.update({
      where: { id: DEMO_IDS.asha },
      data: { email: 'edited@example.com' },
    });

    await seedDemoData(prisma);

    const asha = await prisma.endUser.findUniqueOrThrow({ where: { id: DEMO_IDS.asha } });
    expect(asha.email).toBe('asha@example.com');
  });

  it('leaves an existing template version untouched, because versions are immutable', async () => {
    const prisma = await openTestDatabase();
    await seedDemoData(prisma);
    await prisma.templateVersion.update({
      where: { id: DEMO_IDS.orderShippedSmsV1 },
      data: { body: 'edited text' },
    });

    await seedDemoData(prisma);

    const version = await prisma.templateVersion.findUniqueOrThrow({
      where: { id: DEMO_IDS.orderShippedSmsV1 },
    });
    expect(version.body).toBe('edited text');
  });
});

describe('seedDemoProviderConfigs', () => {
  const cipher = new ProviderConfigCipher({ version: 1, key: new Uint8Array(randomBytes(32)) });
  const acmeEmail = { organizationId: DEMO_IDS.acme, channel: Channel.EMAIL, type: 'smtp' };

  it("stores Acme's Mailpit settings encrypted, readable only as Acme's email row", async () => {
    const prisma = await openTestDatabase();
    await seedDemoData(prisma);

    await seedDemoProviderConfigs(prisma, cipher);

    const row = await prisma.providerConfig.findUniqueOrThrow({
      where: { id: DEMO_IDS.acmeEmailProvider },
    });
    expect(row).toMatchObject({ ...acmeEmail, priority: 1, enabled: true });
    expect(Buffer.from(row.configEncrypted).toString('latin1')).not.toContain('acme.example');
    expect(cipher.decrypt(row.configEncrypted, acmeEmail)).toEqual({
      host: '127.0.0.1',
      port: 1025,
      secure: false,
      from: 'notifications@acme.example',
    });
  });

  it("stores Acme's mock SMS settings as Acme's sms row", async () => {
    const prisma = await openTestDatabase();
    await seedDemoData(prisma);

    await seedDemoProviderConfigs(prisma, cipher);

    const row = await prisma.providerConfig.findUniqueOrThrow({
      where: { id: DEMO_IDS.acmeSmsProvider },
    });
    const acmeSms = { organizationId: DEMO_IDS.acme, channel: Channel.SMS, type: 'mock_sms' };
    expect(row).toMatchObject({ ...acmeSms, priority: 1, enabled: true });
    expect(cipher.decrypt(row.configEncrypted, acmeSms)).toEqual({ from: '+15550109999' });
  });

  it('can run again: still two rows, new bytes, same settings', async () => {
    const prisma = await openTestDatabase();
    await seedDemoData(prisma);
    await seedDemoProviderConfigs(prisma, cipher);
    const before = await prisma.providerConfig.findUniqueOrThrow({
      where: { id: DEMO_IDS.acmeEmailProvider },
    });

    await seedDemoProviderConfigs(prisma, cipher);

    const after = await prisma.providerConfig.findUniqueOrThrow({
      where: { id: DEMO_IDS.acmeEmailProvider },
    });
    expect(await prisma.providerConfig.count()).toBe(2);
    expect(after.configEncrypted).not.toEqual(before.configEncrypted);
    expect(cipher.decrypt(after.configEncrypted, acmeEmail)).toEqual(
      cipher.decrypt(before.configEncrypted, acmeEmail),
    );
  });
});
