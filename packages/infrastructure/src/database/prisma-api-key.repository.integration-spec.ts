import { type ApiKey, type OrganizationId, toApiKeyId, toOrganizationId } from '@notifyx/core';
import { describe, expect, it } from 'vitest';
import { openTestDatabase } from '../../test/test-database.js';
import { UuidV7IdGenerator } from '../uuid-v7-id-generator.js';
import { PrismaUnitOfWork } from './prisma-unit-of-work.js';

const ids = new UuidV7IdGenerator();
const CREATED = new Date('2026-12-06T10:00:00.000Z');
const REVOKED = new Date('2026-12-06T11:00:00.000Z');
const LATER = new Date('2026-12-06T12:00:00.000Z');

/** A fresh database with two tenants, so every test can check the boundary between them. */
async function withTwoTenants() {
  const prisma = await openTestDatabase();
  const unitOfWork = new PrismaUnitOfWork(prisma);
  const acme = toOrganizationId(ids.newId());
  const globex = toOrganizationId(ids.newId());
  await unitOfWork.run(async ({ organizations }) => {
    await organizations.add({ id: acme, name: 'Acme', createdAt: CREATED });
    await organizations.add({ id: globex, name: 'Globex', createdAt: CREATED });
  });
  return { prisma, unitOfWork, acme, globex };
}

function newKey(organizationId: OrganizationId, createdAt: Date = CREATED): ApiKey {
  const prefixId = ids.newId().replaceAll('-', '').slice(-12);
  return {
    id: toApiKeyId(ids.newId()),
    organizationId,
    name: 'production server',
    keyPrefix: `nx_live_${prefixId}`,
    keyHash: `sha256-of-${ids.newId()}`,
    lastUsedAt: undefined,
    revokedAt: undefined,
    createdAt,
  };
}

describe('PrismaApiKeyRepository', () => {
  it('lists only the organization’s own keys, newest first', async () => {
    const { unitOfWork, acme, globex } = await withTwoTenants();
    const older = newKey(acme, CREATED);
    const newer = newKey(acme, LATER);
    const globexKey = newKey(globex);
    await unitOfWork.run(async ({ apiKeys }) => {
      await apiKeys.add(older);
      await apiKeys.add(newer);
      await apiKeys.add(globexKey);
    });

    const listed = await unitOfWork.run(({ apiKeys }) => apiKeys.listByOrganization(acme));

    expect(listed).toEqual([newer, older]);
  });

  it('revokes the organization’s key and reports it revoked', async () => {
    const { unitOfWork, acme } = await withTwoTenants();
    const key = newKey(acme);
    await unitOfWork.run(({ apiKeys }) => apiKeys.add(key));

    const outcome = await unitOfWork.run(({ apiKeys }) => apiKeys.revoke(acme, key.id, REVOKED));

    const [stored] = await unitOfWork.run(({ apiKeys }) => apiKeys.listByOrganization(acme));
    expect(outcome).toBe('revoked');
    expect(stored?.revokedAt).toEqual(REVOKED);
  });

  it('keeps the first revocation time when revoked again, and says it already was', async () => {
    const { unitOfWork, acme } = await withTwoTenants();
    const key = newKey(acme);
    await unitOfWork.run(({ apiKeys }) => apiKeys.add(key));
    await unitOfWork.run(({ apiKeys }) => apiKeys.revoke(acme, key.id, REVOKED));

    const again = await unitOfWork.run(({ apiKeys }) => apiKeys.revoke(acme, key.id, LATER));

    const [stored] = await unitOfWork.run(({ apiKeys }) => apiKeys.listByOrganization(acme));
    expect(again).toBe('alreadyRevoked');
    expect(stored?.revokedAt).toEqual(REVOKED);
  });

  it('cannot revoke another organization’s key, even with its exact ID', async () => {
    const { unitOfWork, acme, globex } = await withTwoTenants();
    const globexKey = newKey(globex);
    await unitOfWork.run(({ apiKeys }) => apiKeys.add(globexKey));

    const outcome = await unitOfWork.run(({ apiKeys }) =>
      apiKeys.revoke(acme, globexKey.id, LATER),
    );

    const [stored] = await unitOfWork.run(({ apiKeys }) => apiKeys.listByOrganization(globex));
    expect(outcome).toBe('notFound');
    expect(stored?.revokedAt).toBeUndefined();
  });

  it('reports an unknown ID as not found', async () => {
    const { unitOfWork, acme } = await withTwoTenants();

    const outcome = await unitOfWork.run(({ apiKeys }) =>
      apiKeys.revoke(acme, toApiKeyId(ids.newId()), LATER),
    );

    expect(outcome).toBe('notFound');
  });

  describe('for the gateway', () => {
    it('finds a key by prefix whatever its tenant, revoked keys included', async () => {
      const { unitOfWork, globex } = await withTwoTenants();
      const key = newKey(globex);
      await unitOfWork.run(({ apiKeys }) => apiKeys.add(key));
      await unitOfWork.run(({ apiKeys }) => apiKeys.revoke(globex, key.id, REVOKED));

      const found = await unitOfWork.run(({ apiKeys }) => apiKeys.findByPrefix(key.keyPrefix));

      expect(found).toEqual({ ...key, revokedAt: REVOKED });
    });

    it('finds nothing for an unknown prefix', async () => {
      const { unitOfWork } = await withTwoTenants();

      const found = await unitOfWork.run(({ apiKeys }) =>
        apiKeys.findByPrefix('nx_live_000000000000'),
      );

      expect(found).toBeUndefined();
    });

    it('records the last use, and never moves it backwards', async () => {
      const { unitOfWork, acme } = await withTwoTenants();
      const key = newKey(acme);
      await unitOfWork.run(({ apiKeys }) => apiKeys.add(key));

      await unitOfWork.run(({ apiKeys }) => apiKeys.recordLastUsed(key.id, LATER));
      // A slower process's write for an earlier request arrives afterwards.
      await unitOfWork.run(({ apiKeys }) => apiKeys.recordLastUsed(key.id, REVOKED));

      const stored = await unitOfWork.run(({ apiKeys }) => apiKeys.findByPrefix(key.keyPrefix));
      expect(stored?.lastUsedAt).toEqual(LATER);
    });
  });
});
