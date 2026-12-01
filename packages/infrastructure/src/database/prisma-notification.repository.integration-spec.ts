import { describe, expect, it } from 'vitest';
import { GLOBEX, newNotification, openSeededDatabase } from '../../test/domain-fixtures.js';
import { PrismaNotificationRepository } from './prisma-notification.repository.js';

// Production code reaches this repository only through PrismaUnitOfWork. These tests build it
// on the plain client to check the mapping alone; the Unit of Work has its own tests.
describe('PrismaNotificationRepository', () => {
  it('reads back exactly what it stored, payload and idempotency pair included', async () => {
    const repository = new PrismaNotificationRepository(await openSeededDatabase());
    const notification = newNotification({
      category: 'orders',
      critical: true,
      idempotency: { key: 'order-42-shipped', requestFingerprint: 'sha256:abc' },
      scheduledAt: new Date('2027-01-01T09:00:00.000Z'),
    });

    await repository.add(notification);

    expect(await repository.findById(notification.organizationId, notification.id)).toEqual(
      notification,
    );
  });

  it('reads a notification sent without an idempotency key back with idempotency null', async () => {
    const repository = new PrismaNotificationRepository(await openSeededDatabase());
    const notification = newNotification({ idempotency: null });

    await repository.add(notification);

    const found = await repository.findById(notification.organizationId, notification.id);
    expect(found?.idempotency).toBeNull();
  });

  it("finds nothing when another tenant asks for this tenant's notification by its ID", async () => {
    const repository = new PrismaNotificationRepository(await openSeededDatabase());
    const acmeNotification = newNotification();
    await repository.add(acmeNotification);

    expect(await repository.findById(GLOBEX, acmeNotification.id)).toBeUndefined();
  });
});
