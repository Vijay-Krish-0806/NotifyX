import { describe, expect, it } from 'vitest';
import { openTestDatabase } from '../../test/test-database.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import { DEMO_IDS, seedDemoData } from './demo-data.js';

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
