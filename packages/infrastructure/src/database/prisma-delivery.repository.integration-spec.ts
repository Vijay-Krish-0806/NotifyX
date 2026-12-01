import { DeliveryConcurrentUpdateError, DeliveryStatus } from '@notifyx/core';
import { describe, expect, it } from 'vitest';
import {
  change,
  GLOBEX,
  newDelivery,
  newNotification,
  openSeededDatabase,
} from '../../test/domain-fixtures.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import { PrismaDeliveryRepository } from './prisma-delivery.repository.js';
import { PrismaNotificationRepository } from './prisma-notification.repository.js';

/** A seeded database holding one Acme notification, and a delivery repository on it. */
async function setUp() {
  const prisma = await openSeededDatabase();
  const notification = newNotification();
  await new PrismaNotificationRepository(prisma).add(notification);
  return { prisma, notification, deliveries: new PrismaDeliveryRepository(prisma) };
}

/** The delivery's timeline as stored, oldest first: [from, to] pairs. */
async function timeline(prisma: PrismaClient, deliveryId: string) {
  const events = await prisma.deliveryEvent.findMany({
    where: { deliveryId },
    orderBy: { createdAt: 'asc' },
  });
  return events.map((event) => [event.fromStatus, event.toStatus]);
}

// Built on the plain client to test the repository alone; production code reaches it only
// through PrismaUnitOfWork, which makes each save atomic.
describe('PrismaDeliveryRepository', () => {
  it('inserts a new delivery with its "created" event and reads it back unchanged', async () => {
    const { prisma, notification, deliveries } = await setUp();
    const delivery = newDelivery(notification);

    await deliveries.save(delivery);

    const found = await deliveries.findById(delivery.organizationId, delivery.id);
    expect(found?.snapshot()).toEqual(delivery.snapshot());
    expect(await timeline(prisma, delivery.id)).toEqual([[null, 'PENDING']]);
  });

  it('writes one delivery_events row for every transition since the last save', async () => {
    const { prisma, notification, deliveries } = await setUp();
    const delivery = newDelivery(notification);
    await deliveries.save(delivery);

    delivery.transitionTo(DeliveryStatus.QUEUED, change('routed to the email queue', 1));
    delivery.transitionTo(DeliveryStatus.PROCESSING, change('picked up by a worker', 2));
    await deliveries.save(delivery);

    expect((await deliveries.findById(delivery.organizationId, delivery.id))?.status).toBe(
      DeliveryStatus.PROCESSING,
    );
    expect(await timeline(prisma, delivery.id)).toEqual([
      [null, 'PENDING'],
      ['PENDING', 'QUEUED'],
      ['QUEUED', 'PROCESSING'],
    ]);
  });

  it('writes no events again when saved a second time without changes', async () => {
    const { prisma, notification, deliveries } = await setUp();
    const delivery = newDelivery(notification);
    await deliveries.save(delivery);

    await deliveries.save(delivery);

    expect(await timeline(prisma, delivery.id)).toHaveLength(1);
  });

  it('rejects a save from a stale copy and writes nothing for it', async () => {
    const { prisma, notification, deliveries } = await setUp();
    const delivery = newDelivery(notification);
    await deliveries.save(delivery);
    // Two workers load the same PENDING delivery.
    const first = await deliveries.findById(delivery.organizationId, delivery.id);
    const second = await deliveries.findById(delivery.organizationId, delivery.id);
    if (first === undefined || second === undefined) throw new Error('delivery not found');

    first.transitionTo(DeliveryStatus.QUEUED, change('routed', 1));
    await deliveries.save(first);
    second.transitionTo(DeliveryStatus.CANCELED, change('canceled by the customer', 1));

    await expect(deliveries.save(second)).rejects.toThrow(DeliveryConcurrentUpdateError);
    // The first worker's change stands, and the timeline has no CANCELED event.
    expect((await deliveries.findById(delivery.organizationId, delivery.id))?.status).toBe(
      DeliveryStatus.QUEUED,
    );
    expect(await timeline(prisma, delivery.id)).toEqual([
      [null, 'PENDING'],
      ['PENDING', 'QUEUED'],
    ]);
    // The rejected copy was not marked saved: its event is still waiting, not silently dropped.
    expect(second.unsavedEvents).toHaveLength(1);
  });

  it("finds nothing when another tenant asks for this tenant's delivery by its ID", async () => {
    const { notification, deliveries } = await setUp();
    const delivery = newDelivery(notification);
    await deliveries.save(delivery);

    expect(await deliveries.findById(GLOBEX, delivery.id)).toBeUndefined();
  });
});
