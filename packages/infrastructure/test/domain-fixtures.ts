/**
 * Builders for domain objects in integration tests, on top of the demo data (two tenants, Asha,
 * the order-shipped templates). Each test changes only the field it is about, so the test body
 * shows what matters and the rest stays here.
 */
import {
  Channel,
  Delivery,
  type Notification,
  type StatusChange,
  toDeliveryEventId,
  toDeliveryId,
  toEndUserId,
  toNotificationId,
  toOrganizationId,
  toTemplateVersionId,
} from '@notifyx/core';
import { DEMO_IDS, seedDemoData } from '../src/database/demo-data.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { UuidV7IdGenerator } from '../src/uuid-v7-id-generator.js';
import { openTestDatabase } from './test-database.js';

const ids = new UuidV7IdGenerator();

export const ACME = toOrganizationId(DEMO_IDS.acme);
export const GLOBEX = toOrganizationId(DEMO_IDS.globex);

/** A fresh test database with the demo tenants, end users and templates the builders refer to. */
export async function openSeededDatabase(): Promise<PrismaClient> {
  const prisma = await openTestDatabase();
  await seedDemoData(prisma);
  return prisma;
}

/** An Acme notification to Asha. Pass fields to override, e.g. `{ idempotency: null }`. */
export function newNotification(overrides: Partial<Notification> = {}): Notification {
  return {
    id: toNotificationId(ids.newId()),
    organizationId: ACME,
    endUserId: toEndUserId(DEMO_IDS.asha),
    event: 'order-shipped',
    payload: { name: 'Asha', orderId: '42', items: [{ sku: 'A-1', quantity: 2 }], gift: null },
    category: null,
    critical: false,
    idempotency: null,
    scheduledAt: null,
    createdAt: new Date(),
    ...overrides,
  };
}

/** A new (never saved) delivery of `notification`, with its 'created' event recorded. */
export function newDelivery(
  notification: Notification,
  channel: Channel = Channel.EMAIL,
): Delivery {
  const templateVersionId =
    channel === Channel.SMS ? DEMO_IDS.orderShippedSmsV1 : DEMO_IDS.orderShippedEmailV1;
  return Delivery.create(
    {
      id: toDeliveryId(ids.newId()),
      organizationId: notification.organizationId,
      notificationId: notification.id,
      channel,
      templateVersionId: toTemplateVersionId(templateVersionId),
      scheduledAt: null,
    },
    { eventId: toDeliveryEventId(ids.newId()), at: new Date() },
  );
}

/**
 * What `transitionTo` needs: a fresh event ID, a reason and a time.
 *
 * `secondsLater` moves the time forward. Steps that run in the same millisecond get the same
 * created_at, and a timeline ordered by created_at would then list them in any order, so a test
 * that checks the order gives each step its own time.
 */
export function change(reason: string, secondsLater = 0): StatusChange {
  return {
    eventId: toDeliveryEventId(ids.newId()),
    reason,
    at: new Date(Date.now() + secondsLater * 1000),
  };
}

/**
 * Returns a function that resolves only once it has been called `parties` times. Race tests
 * call it inside each transaction, so all of them are open before any of them runs its
 * statement: without it the "parallel" transactions start one after another and barely overlap
 * (tried: a naive check-then-insert then passed a race test it should fail).
 */
export function barrier(parties: number): () => Promise<void> {
  let arrived = 0;
  let release: () => void = () => undefined;
  const allArrived = new Promise<void>((resolve) => {
    release = resolve;
  });
  return () => {
    arrived += 1;
    if (arrived === parties) release();
    return allArrived;
  };
}
