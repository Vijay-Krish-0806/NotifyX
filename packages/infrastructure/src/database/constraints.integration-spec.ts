/**
 * The database's own rules, each broken on purpose (M2 "prove it").
 *
 * Why test constraints at all: application code checks things too ("is this external ID taken?"),
 * but two requests can both check, both see "free", and both insert. Only a unique constraint
 * decides that race, because the database checks and writes in one step. These tests make sure
 * every such rule exists, so a future migration cannot drop one without a red build.
 *
 * Each case makes its own parent rows (with random values), so the only rule a case can break is
 * the one it is about.
 */
import { randomUUIDv7 } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openSeededDatabase } from '../../test/domain-fixtures.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import { DEMO_IDS } from './demo-data.js';

const ACME = DEMO_IDS.acme;
const GLOBEX = DEMO_IDS.globex;
const id = (): string => randomUUIDv7();

// Prisma's error codes (https://www.prisma.io/docs/orm/reference/error-reference).
const UNIQUE_VIOLATION = { code: 'P2002' };
const FOREIGN_KEY_VIOLATION = { code: 'P2003' };

// Parent rows. Every unique value in them is random, so creating one never collides.

async function newEndUser(db: PrismaClient, organizationId: string): Promise<string> {
  const row = await db.endUser.create({
    data: { id: id(), organizationId, externalId: `user-${id()}` },
  });
  return row.id;
}

async function newTemplateVersion(db: PrismaClient, organizationId: string) {
  const template = await db.template.create({
    data: { id: id(), organizationId, key: `key-${id()}`, channel: 'email', currentVersion: 1 },
  });
  const version = await db.templateVersion.create({
    data: { id: id(), organizationId, templateId: template.id, version: 1, body: 'Hello' },
  });
  return { templateId: template.id, templateVersionId: version.id };
}

async function newNotification(db: PrismaClient, organizationId: string): Promise<string> {
  const endUserId = await newEndUser(db, organizationId);
  const row = await db.notification.create({
    data: { id: id(), organizationId, endUserId, event: 'order-shipped', payload: {} },
  });
  return row.id;
}

async function newDelivery(db: PrismaClient, organizationId: string): Promise<string> {
  const notificationId = await newNotification(db, organizationId);
  const { templateVersionId } = await newTemplateVersion(db, organizationId);
  const now = new Date();
  const row = await db.delivery.create({
    data: {
      id: id(),
      organizationId,
      notificationId,
      channel: 'email',
      status: 'PENDING',
      templateVersionId,
      createdAt: now,
      updatedAt: now,
    },
  });
  return row.id;
}

interface UniqueCase {
  /** The constraint, as the schema names its columns. */
  readonly rule: string;
  /**
   * 'tenant': the same value is allowed once per organization.
   * 'global': once in the whole table, because it is looked up before any tenant is known
   * (logging in by email, finding an API key by its prefix, finding a refresh token).
   */
  readonly scope: 'tenant' | 'global';
  /** Inserts a row whose unique columns always get the same values in the given tenant. */
  readonly insert: (db: PrismaClient, organizationId: string) => Promise<unknown>;
}

const UNIQUE_CASES: readonly UniqueCase[] = [
  {
    rule: 'members (email)',
    scope: 'global',
    insert: (db, organizationId) =>
      db.member.create({
        data: { id: id(), organizationId, email: 'owner@example.com', passwordHash: 'hash' },
      }),
  },
  {
    rule: 'api_keys (key_prefix)',
    scope: 'global',
    insert: (db, organizationId) =>
      db.apiKey.create({
        data: { id: id(), organizationId, name: 'ci', keyPrefix: 'nx_live_ab12', keyHash: 'h' },
      }),
  },
  {
    rule: 'refresh_tokens (token_hash)',
    scope: 'global',
    insert: async (db, organizationId) => {
      const member = await db.member.create({
        data: { id: id(), organizationId, email: `${id()}@example.com`, passwordHash: 'hash' },
      });
      return db.refreshToken.create({
        data: {
          id: id(),
          memberId: member.id,
          tokenHash: 'same-token-hash',
          familyId: id(),
          expiresAt: new Date(Date.now() + 60_000),
        },
      });
    },
  },
  {
    rule: 'end_users (organization_id, external_id)',
    scope: 'tenant',
    insert: (db, organizationId) =>
      db.endUser.create({ data: { id: id(), organizationId, externalId: 'user-99' } }),
  },
  {
    rule: 'templates (organization_id, key, channel)',
    scope: 'tenant',
    insert: (db, organizationId) =>
      db.template.create({
        data: { id: id(), organizationId, key: 'welcome', channel: 'email', currentVersion: 1 },
      }),
  },
  {
    rule: 'template_versions (organization_id, template_id, version)',
    scope: 'tenant',
    insert: async (db, organizationId) => {
      // One template per tenant, reused, so the second insert is a second version 1 of it.
      const key = 'versioned';
      const template = await db.template.upsert({
        where: { organizationId_key_channel: { organizationId, key, channel: 'email' } },
        create: { id: id(), organizationId, key, channel: 'email', currentVersion: 1 },
        update: {},
      });
      return db.templateVersion.create({
        data: { id: id(), organizationId, templateId: template.id, version: 1, body: 'Hello' },
      });
    },
  },
  {
    rule: 'provider_configs (organization_id, channel, priority)',
    scope: 'tenant',
    insert: (db, organizationId) =>
      db.providerConfig.create({
        data: {
          id: id(),
          organizationId,
          channel: 'email',
          type: 'smtp',
          priority: 1,
          configEncrypted: new Uint8Array([1, 2, 3]),
        },
      }),
  },
  {
    rule: 'preferences (organization_id, end_user_id, category, channel)',
    scope: 'tenant',
    insert: async (db, organizationId) => {
      // One end user per tenant, reused, so the second insert targets the same person.
      const externalId = 'preference-owner';
      const endUser = await db.endUser.upsert({
        where: { organizationId_externalId: { organizationId, externalId } },
        create: { id: id(), organizationId, externalId },
        update: {},
      });
      return db.preference.create({
        data: {
          id: id(),
          organizationId,
          endUserId: endUser.id,
          category: 'marketing',
          channel: 'email',
          enabled: false,
        },
      });
    },
  },
  {
    rule: 'notifications (organization_id, idempotency_key)',
    scope: 'tenant',
    insert: async (db, organizationId) =>
      db.notification.create({
        data: {
          id: id(),
          organizationId,
          endUserId: await newEndUser(db, organizationId),
          event: 'order-shipped',
          payload: {},
          idempotencyKey: 'order-42-shipped',
          requestFingerprint: 'sha256:abc',
        },
      }),
  },
];

describe('unique constraints', () => {
  it.each(UNIQUE_CASES)('$rule rejects a second row with the same values', async (rule) => {
    const db = await openSeededDatabase();
    await rule.insert(db, ACME);

    await expect(rule.insert(db, ACME)).rejects.toMatchObject(UNIQUE_VIOLATION);
  });

  it.each(UNIQUE_CASES.filter((rule) => rule.scope === 'tenant'))(
    '$rule allows the same values in another tenant',
    async (rule) => {
      const db = await openSeededDatabase();
      await rule.insert(db, ACME);

      await expect(rule.insert(db, GLOBEX)).resolves.toBeDefined();
    },
  );

  it.each(UNIQUE_CASES.filter((rule) => rule.scope === 'global'))(
    '$rule rejects the same value even in another tenant',
    async (rule) => {
      const db = await openSeededDatabase();
      await rule.insert(db, ACME);

      await expect(rule.insert(db, GLOBEX)).rejects.toMatchObject(UNIQUE_VIOLATION);
    },
  );

  // These two live on rows that need a delivery or notification, so they get their own tests.

  it('deliveries (organization_id, notification_id, channel) allows one email per notification', async () => {
    const db = await openSeededDatabase();
    const notificationId = await newNotification(db, ACME);
    const { templateVersionId } = await newTemplateVersion(db, ACME);
    const now = new Date();
    const emailDelivery = () =>
      db.delivery.create({
        data: {
          id: id(),
          organizationId: ACME,
          notificationId,
          channel: 'email',
          status: 'PENDING',
          templateVersionId,
          createdAt: now,
          updatedAt: now,
        },
      });
    await emailDelivery();

    await expect(emailDelivery()).rejects.toMatchObject(UNIQUE_VIOLATION);
  });

  it('delivery_attempts (organization_id, delivery_id, attempt_no) allows one attempt 1', async () => {
    const db = await openSeededDatabase();
    const deliveryId = await newDelivery(db, ACME);
    const firstAttempt = () =>
      db.deliveryAttempt.create({
        data: {
          id: id(),
          organizationId: ACME,
          deliveryId,
          provider: 'smtp',
          attemptNo: 1,
          outcome: 'failed',
          retryable: true,
          latencyMs: 120,
        },
      });
    await firstAttempt();

    await expect(firstAttempt()).rejects.toMatchObject(UNIQUE_VIOLATION);
  });

  it('lets any number of notifications go without an idempotency key (NULLs never collide)', async () => {
    const db = await openSeededDatabase();

    await newNotification(db, ACME);
    await newNotification(db, ACME);

    expect(await db.notification.count({ where: { idempotencyKey: null } })).toBe(2);
  });
});

/**
 * What a CHECK violation looks like from Prisma 7.10.1 with the pg driver adapter (observed, not
 * documented as stable): code P2039, with Postgres' own error inside, SQLSTATE 23514 and a
 * message that names the constraint. Matching the name proves the intended rule fired, not some
 * other error on the same insert.
 */
function checkViolation(constraint: string) {
  return {
    meta: {
      driverAdapterError: {
        cause: { code: '23514', message: expect.stringContaining(`"${constraint}"`) as unknown },
      },
    },
  };
}

interface CheckCase {
  readonly constraint: string;
  /** Inserts or updates a row so that it breaks exactly this CHECK. */
  readonly violate: (db: PrismaClient) => Promise<unknown>;
}

const CHECK_CASES: readonly CheckCase[] = [
  {
    constraint: 'notifications_idempotency_pair_check',
    violate: async (db) =>
      db.notification.create({
        data: {
          id: id(),
          organizationId: ACME,
          endUserId: await newEndUser(db, ACME),
          event: 'order-shipped',
          payload: {},
          // A key without its fingerprint: a retry could not be compared with the original.
          idempotencyKey: 'order-42-shipped',
        },
      }),
  },
  {
    constraint: 'delivery_events_status_changes_check',
    violate: async (db) =>
      db.deliveryEvent.create({
        data: {
          id: id(),
          organizationId: ACME,
          deliveryId: await newDelivery(db, ACME),
          fromStatus: 'QUEUED',
          toStatus: 'QUEUED',
          reason: 'not a change at all',
          createdAt: new Date(),
        },
      }),
  },
  {
    constraint: 'delivery_attempts_attempt_no_check',
    violate: async (db) =>
      db.deliveryAttempt.create({
        data: {
          id: id(),
          organizationId: ACME,
          deliveryId: await newDelivery(db, ACME),
          provider: 'smtp',
          attemptNo: 0,
          outcome: 'failed',
          retryable: true,
          latencyMs: 120,
        },
      }),
  },
  {
    constraint: 'delivery_attempts_latency_ms_check',
    violate: async (db) =>
      db.deliveryAttempt.create({
        data: {
          id: id(),
          organizationId: ACME,
          deliveryId: await newDelivery(db, ACME),
          provider: 'smtp',
          attemptNo: 1,
          outcome: 'failed',
          retryable: true,
          latencyMs: -5,
        },
      }),
  },
  {
    constraint: 'templates_current_version_check',
    violate: (db) =>
      db.template.create({
        data: { id: id(), organizationId: ACME, key: 'zero', channel: 'email', currentVersion: 0 },
      }),
  },
  {
    constraint: 'template_versions_version_check',
    violate: (db) =>
      db.templateVersion.update({
        where: { id: DEMO_IDS.orderShippedEmailV1 },
        data: { version: 0 },
      }),
  },
  {
    constraint: 'deliveries_version_check',
    violate: async (db) =>
      db.delivery.update({ where: { id: await newDelivery(db, ACME) }, data: { version: 0 } }),
  },
  {
    // A failure status without its code: a replayed response would say FAILED with no reason.
    constraint: 'deliveries_error_code_check',
    violate: async (db) =>
      db.delivery.update({
        where: { id: await newDelivery(db, ACME) },
        data: { status: 'FAILED' },
      }),
  },
  {
    // The other direction: a code left on a status that is not a failure.
    constraint: 'deliveries_error_code_check',
    violate: async (db) =>
      db.delivery.update({
        where: { id: await newDelivery(db, ACME) },
        data: { errorCode: 'smtp_550' },
      }),
  },
];

describe('CHECK constraints', () => {
  it.each(CHECK_CASES)(
    '$constraint rejects a row that breaks it',
    async ({ constraint, violate }) => {
      const db = await openSeededDatabase();

      await expect(violate(db)).rejects.toMatchObject(checkViolation(constraint));
    },
  );
});

describe('composite tenant foreign keys', () => {
  it("rejects a delivery in one tenant that points at another tenant's notification", async () => {
    const db = await openSeededDatabase();
    const acmeNotificationId = await newNotification(db, ACME);
    const { templateVersionId: globexVersionId } = await newTemplateVersion(db, GLOBEX);
    const now = new Date();

    const crossTenant = db.delivery.create({
      data: {
        id: id(),
        organizationId: GLOBEX,
        notificationId: acmeNotificationId,
        channel: 'email',
        status: 'PENDING',
        templateVersionId: globexVersionId,
        createdAt: now,
        updatedAt: now,
      },
    });

    // (GLOBEX, acmeNotificationId) matches no (organization_id, id) pair in notifications.
    await expect(crossTenant).rejects.toMatchObject(FOREIGN_KEY_VIOLATION);
  });
});
