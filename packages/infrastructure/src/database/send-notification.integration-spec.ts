/**
 * The pieces M4 step 4a adds on the database side, and SendNotification running on all of them
 * against a real Postgres: Prisma Unit of Work, provider resolver, encrypted configs, Mustache.
 * SMS goes through the mock provider, so no network is needed; email to Mailpit is covered by
 * the API's step 4b test and by smtp-email-provider.integration-spec.ts.
 *
 * Real SQL matters here: foreign keys (a delivery must point at an existing template version),
 * the attempt_outcome enum, the unique attempt number and the transactions themselves are
 * exactly what in-memory fakes cannot check.
 */
import { randomBytes } from 'node:crypto';
import {
  Channel,
  IdempotencyKeyReusedError,
  reviseTemplate,
  SendNotification,
  type SendNotificationCommand,
  toDeliveryAttemptId,
  toDeliveryId,
  toTemplateId,
  toTemplateVersionId,
  type UnitOfWork,
} from '@notifyx/core';
import { describe, expect, it } from 'vitest';
import { ACME, barrier, change, GLOBEX, openSeededDatabase } from '../../test/domain-fixtures.js';
import { ProviderConfigCipher } from '../crypto/provider-config-cipher.js';
import { PrismaProviderResolver } from '../providers/prisma-provider-resolver.js';
import { SystemClock } from '../system-clock.js';
import { MustacheTemplateRenderer } from '../templating/mustache-template-renderer.js';
import { UuidV7IdGenerator } from '../uuid-v7-id-generator.js';
import { DEMO_IDS, seedDemoProviderConfigs } from './demo-data.js';
import { PrismaUnitOfWork } from './prisma-unit-of-work.js';

const ids = new UuidV7IdGenerator();
const renderer = new MustacheTemplateRenderer();
const cipher = new ProviderConfigCipher({ version: 1, key: new Uint8Array(randomBytes(32)) });

async function open(wrap: (unitOfWork: UnitOfWork) => UnitOfWork = (same) => same) {
  const prisma = await openSeededDatabase();
  await seedDemoProviderConfigs(prisma, cipher);
  const unitOfWork = new PrismaUnitOfWork(prisma);
  const sendNotification = new SendNotification({
    unitOfWork: wrap(unitOfWork),
    providers: new PrismaProviderResolver(prisma, cipher),
    renderer,
    ids,
    clock: new SystemClock(),
  });
  return { prisma, unitOfWork, sendNotification };
}

const smsToAsha: SendNotificationCommand = {
  organizationId: ACME,
  to: 'user-42',
  event: 'order-shipped',
  payload: { orderId: 'A-42', name: 'Asha' },
  channels: [Channel.SMS],
  idempotency: null,
};

const keyedSms = (requestFingerprint = 'fp-1'): SendNotificationCommand => ({
  ...smsToAsha,
  idempotency: { key: 'order-A-42-shipped', requestFingerprint },
});

/**
 * Makes the first key lookup of each of `parties` requests wait until all of them have done
 * theirs. So every request finds "no notification with this key yet", and they reach the insert
 * together: the real race, which plain Promise.all would rarely produce (one request usually
 * commits before the next one looks). Only a SELECT has run when they wait, so no lock is held.
 */
function lookupsMeetFirst(parties: number): (unitOfWork: UnitOfWork) => UnitOfWork {
  const allLookedUp = barrier(parties);
  let lookups = 0;
  return (inner) => ({
    run: (work) =>
      inner.run((repositories) => {
        const { notifications } = repositories;
        return work({
          ...repositories,
          // Methods listed one by one: a repository is a class, and spreading it would drop
          // the methods (they live on its prototype).
          notifications: {
            add: (notification) => notifications.add(notification),
            findById: (organizationId, id) => notifications.findById(organizationId, id),
            findByIdempotencyKey: async (organizationId, key) => {
              const found = await notifications.findByIdempotencyKey(organizationId, key);
              lookups += 1;
              if (lookups <= parties) await allLookedUp();
              return found;
            },
          },
        });
      }),
  });
}

describe('PrismaTemplateRepository.findCurrentForEvent', () => {
  it("returns each channel's template with its current version, by channel", async () => {
    const { unitOfWork } = await open();

    const found = await unitOfWork.run(({ templates }) =>
      templates.findCurrentForEvent(ACME, 'order-shipped'),
    );

    expect(found.map(({ template, version }) => [template.channel, version.id])).toEqual([
      ['email', DEMO_IDS.orderShippedEmailV1],
      ['sms', DEMO_IDS.orderShippedSmsV1],
    ]);
  });

  it('follows a new version once it is saved', async () => {
    const { unitOfWork } = await open();
    const revised = await unitOfWork.run(async ({ templates }) => {
      const sms = await templates.findById(ACME, toTemplateId(DEMO_IDS.orderShippedSms));
      if (sms === undefined) throw new Error('seeded template missing');
      const next = reviseTemplate(
        sms,
        {
          versionId: toTemplateVersionId(ids.newId()),
          baseVersion: 1,
          content: { subject: null, body: 'v2 {{orderId}}' },
          at: new Date(),
        },
        renderer,
      );
      await templates.addVersion(next.version);
      return next.version;
    });

    const found = await unitOfWork.run(({ templates }) =>
      templates.findCurrentForEvent(ACME, 'order-shipped'),
    );

    expect(found.find(({ template }) => template.channel === 'sms')?.version).toEqual(revised);
  });

  it("finds nothing for another tenant's event or an unknown one", async () => {
    const { unitOfWork } = await open();

    const [globex, typo] = await unitOfWork.run(({ templates }) =>
      Promise.all([
        templates.findCurrentForEvent(GLOBEX, 'order-shipped'),
        templates.findCurrentForEvent(ACME, 'order-shiped'),
      ]),
    );

    expect([globex, typo]).toEqual([[], []]);
  });
});

describe('SendNotification on Postgres', () => {
  it('stores the notification, the SENT delivery, its whole timeline and the attempt', async () => {
    const { prisma, sendNotification } = await open();

    const result = await sendNotification.execute(smsToAsha);

    const deliveryId = result.deliveries[0]?.id ?? '';
    expect(result.deliveries).toEqual([
      { id: deliveryId, channel: 'sms', status: 'SENT', provider: 'mock_sms', errorCode: null },
    ]);
    expect(await prisma.delivery.findUniqueOrThrow({ where: { id: deliveryId } })).toMatchObject({
      status: 'SENT',
      provider: 'mock_sms',
      templateVersionId: DEMO_IDS.orderShippedSmsV1,
      version: 2,
    });
    const events = await prisma.deliveryEvent.findMany({
      where: { deliveryId },
      orderBy: { createdAt: 'asc' },
    });
    expect(events.map(({ toStatus }) => toStatus).sort()).toEqual(
      ['PENDING', 'PROCESSING', 'SENT'].sort(),
    );
    expect(await prisma.deliveryAttempt.findMany({ where: { deliveryId } })).toEqual([
      expect.objectContaining({
        provider: 'mock_sms',
        attemptNo: 1,
        outcome: 'succeeded',
        errorCode: null,
        retryable: false,
      }),
    ]);
  });

  it('stores a retryable provider failure as FAILED with a retryable attempt (M4 rule)', async () => {
    const { prisma, sendNotification } = await open();
    // The mock's "temporarily unavailable" magic number.
    await prisma.endUser.update({
      where: { id: DEMO_IDS.asha },
      data: { phone: '+15550100002' },
    });

    const result = await sendNotification.execute(smsToAsha);

    const deliveryId = result.deliveries[0]?.id ?? '';
    expect(result.deliveries[0]).toMatchObject({ status: 'FAILED', errorCode: 'mock_unavailable' });
    expect(await prisma.deliveryAttempt.findFirstOrThrow({ where: { deliveryId } })).toMatchObject({
      outcome: 'failed',
      errorCode: 'mock_unavailable',
      retryable: true,
    });
  });

  it('fails a channel without a provider config and writes no attempt (Globex-like case)', async () => {
    const { prisma, sendNotification } = await open();
    await prisma.providerConfig.update({
      where: { id: DEMO_IDS.acmeSmsProvider },
      data: { enabled: false },
    });

    const result = await sendNotification.execute(smsToAsha);

    expect(result.deliveries[0]).toMatchObject({
      status: 'FAILED',
      provider: null,
      errorCode: 'no_provider_configured',
    });
    expect(await prisma.deliveryAttempt.count()).toBe(0);
  });

  it('stores the error code of a FAILED delivery in its own column', async () => {
    const { prisma, sendNotification } = await open();
    await prisma.endUser.update({ where: { id: DEMO_IDS.asha }, data: { phone: null } });

    const result = await sendNotification.execute(smsToAsha);

    expect(
      await prisma.delivery.findUniqueOrThrow({ where: { id: result.deliveries[0]?.id ?? '' } }),
    ).toMatchObject({ status: 'FAILED', errorCode: 'missing_contact' });
  });
});

describe('SendNotification with an Idempotency-Key, on Postgres', () => {
  it('answers a repeat with the stored notification and sends nothing again', async () => {
    const { prisma, sendNotification } = await open();
    const first = await sendNotification.execute(keyedSms());

    const repeat = await sendNotification.execute(keyedSms());

    expect(repeat).toEqual({ ...first, replayed: true });
    expect(await prisma.notification.count()).toBe(1);
    expect(await prisma.deliveryAttempt.count()).toBe(1);
  });

  it('rebuilds a FAILED channel with its error code, as the first answer had it', async () => {
    const { prisma, sendNotification } = await open();
    await prisma.endUser.update({ where: { id: DEMO_IDS.asha }, data: { phone: null } });
    const command = { ...keyedSms(), channels: undefined };
    const first = await sendNotification.execute(command);

    const repeat = await sendNotification.execute(command);

    expect(repeat.deliveries).toEqual(first.deliveries);
    expect(repeat.deliveries.map(({ channel, errorCode }) => [channel, errorCode])).toEqual([
      ['email', null],
      ['sms', 'missing_contact'],
    ]);
  });

  it('refuses the same key with a different body and stores nothing', async () => {
    const { prisma, sendNotification } = await open();
    await sendNotification.execute(keyedSms('fp-1'));

    await expect(sendNotification.execute(keyedSms('fp-2'))).rejects.toThrow(
      IdempotencyKeyReusedError,
    );
    expect(await prisma.notification.count()).toBe(1);
  });

  it("never finds another tenant's notification by its key", async () => {
    const { unitOfWork, sendNotification } = await open();
    await sendNotification.execute(keyedSms());

    const lookup = await unitOfWork.run(({ notifications }) =>
      notifications.findByIdempotencyKey(GLOBEX, 'order-A-42-shipped'),
    );

    expect(lookup).toBeUndefined();
  });

  it('sends once when parallel requests race with the same key', async () => {
    const PARALLEL_REQUESTS = 3;
    const { prisma, sendNotification } = await open(lookupsMeetFirst(PARALLEL_REQUESTS));

    const results = await Promise.all(
      Array.from({ length: PARALLEL_REQUESTS }, () => sendNotification.execute(keyedSms())),
    );

    expect(results.filter(({ replayed }) => !replayed)).toHaveLength(1);
    expect(new Set(results.map(({ notification }) => notification.id)).size).toBe(1);
    expect(await prisma.notification.count()).toBe(1);
    expect(await prisma.delivery.count()).toBe(1);
    expect(await prisma.deliveryAttempt.count()).toBe(1);
  });
});

describe('PrismaDeliveryAttemptRepository', () => {
  it('refuses a second attempt 1, and rolls back the status change saved with it', async () => {
    const { prisma, unitOfWork, sendNotification } = await open();
    const sent = await sendNotification.execute(smsToAsha);
    const deliveryId = sent.deliveries[0]?.id ?? '';
    const delivery = await unitOfWork.run(({ deliveries }) =>
      deliveries.findById(ACME, toDeliveryId(deliveryId)),
    );
    if (delivery === undefined) throw new Error('the sent delivery was not stored');
    delivery.transitionTo('DELIVERED', change('provider report'));

    const duplicate = unitOfWork.run(async ({ deliveries, deliveryAttempts }) => {
      await deliveries.save(delivery);
      await deliveryAttempts.add({
        id: toDeliveryAttemptId(ids.newId()),
        organizationId: ACME,
        deliveryId: delivery.id,
        provider: 'mock_sms',
        attemptNo: 1,
        outcome: 'succeeded',
        errorCode: null,
        retryable: false,
        latencyMs: 1,
        createdAt: new Date(),
      });
    });

    await expect(duplicate).rejects.toThrow();
    expect(await prisma.delivery.findUniqueOrThrow({ where: { id: deliveryId } })).toMatchObject({
      status: 'SENT',
    });
    expect(await prisma.deliveryAttempt.count({ where: { deliveryId } })).toBe(1);
  });
});
