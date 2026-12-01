import { Channel } from '@notifyx/core';
import { describe, expect, it } from 'vitest';
import { newDelivery, newNotification, openSeededDatabase } from '../../test/domain-fixtures.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import { PrismaUnitOfWork } from './prisma-unit-of-work.js';

/** How many rows of each kind exist: the evidence of what was committed. */
async function rowCounts(prisma: PrismaClient) {
  return {
    notifications: await prisma.notification.count(),
    deliveries: await prisma.delivery.count(),
    deliveryEvents: await prisma.deliveryEvent.count(),
  };
}

describe('PrismaUnitOfWork', () => {
  it("commits every write together and returns the work's result", async () => {
    const prisma = await openSeededDatabase();
    const notification = newNotification();

    const result = await new PrismaUnitOfWork(prisma).run(async ({ notifications, deliveries }) => {
      await notifications.add(notification);
      await deliveries.save(newDelivery(notification, Channel.EMAIL));
      await deliveries.save(newDelivery(notification, Channel.SMS));
      return notification.id;
    });

    expect(result).toBe(notification.id);
    expect(await rowCounts(prisma)).toEqual({
      notifications: 1,
      deliveries: 2,
      deliveryEvents: 2,
    });
  });

  it('writes nothing when the work throws halfway, and rethrows the same error', async () => {
    const prisma = await openSeededDatabase();
    const notification = newNotification();
    const crash = new Error('process died after the first delivery');

    const run = new PrismaUnitOfWork(prisma).run(async ({ notifications, deliveries }) => {
      await notifications.add(notification);
      await deliveries.save(newDelivery(notification, Channel.EMAIL));
      throw crash;
    });

    await expect(run).rejects.toBe(crash);
    expect(await rowCounts(prisma)).toEqual({ notifications: 0, deliveries: 0, deliveryEvents: 0 });
  });

  it('writes nothing when the database rejects a write halfway', async () => {
    const prisma = await openSeededDatabase();
    const notification = newNotification();

    // A second email delivery for the same notification breaks the unique key
    // (organization_id, notification_id, channel) on the last write.
    const run = new PrismaUnitOfWork(prisma).run(async ({ notifications, deliveries }) => {
      await notifications.add(notification);
      await deliveries.save(newDelivery(notification, Channel.EMAIL));
      await deliveries.save(newDelivery(notification, Channel.EMAIL));
    });

    // P2002 is Prisma's code for a unique constraint violation.
    await expect(run).rejects.toMatchObject({ code: 'P2002' });
    expect(await rowCounts(prisma)).toEqual({ notifications: 0, deliveries: 0, deliveryEvents: 0 });
  });
});
