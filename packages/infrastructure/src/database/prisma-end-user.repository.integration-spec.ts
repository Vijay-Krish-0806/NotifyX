import {
  type EndUser,
  EndUserHasNotificationsError,
  normalizeEmail,
  type OrganizationId,
  toEndUserId,
} from '@notifyx/core';
import { describe, expect, it } from 'vitest';
import { ACME, GLOBEX, newNotification, openSeededDatabase } from '../../test/domain-fixtures.js';
import { UuidV7IdGenerator } from '../uuid-v7-id-generator.js';
import { PrismaUnitOfWork } from './prisma-unit-of-work.js';

const ids = new UuidV7IdGenerator();
const FIRST_SEEN = new Date('2026-12-07T10:00:00.000Z');
const LATER = new Date('2026-12-07T11:00:00.000Z');
// In the demo data: Acme's Asha, who already has notifications, and Globex's own 'user-42'.
const ASHA_EXTERNAL_ID = 'user-42';

async function open() {
  const prisma = await openSeededDatabase();
  return { prisma, unitOfWork: new PrismaUnitOfWork(prisma) };
}

/** Returns a function that resolves only once it has been called `parties` times. */
function barrier(parties: number): () => Promise<void> {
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

/** What the API builds from a PUT: a fresh id and time, used only if the user is new. */
function candidate(
  externalId: string,
  overrides: Partial<EndUser> = {},
  organizationId: OrganizationId = ACME,
): EndUser {
  return {
    id: toEndUserId(ids.newId()),
    organizationId,
    externalId,
    email: normalizeEmail('ravi@acme.example'),
    phone: '+919876543210',
    locale: 'en-IN',
    timezone: 'Asia/Kolkata',
    createdAt: FIRST_SEEN,
    ...overrides,
  };
}

describe('PrismaEndUserRepository', () => {
  it('creates an end user it has not seen, and reads it back by external ID', async () => {
    const { unitOfWork } = await open();
    const ravi = candidate('user-100');

    const result = await unitOfWork.run(({ endUsers }) => endUsers.upsert(ravi));

    expect(result).toEqual({ outcome: 'created', endUser: ravi });
    const found = await unitOfWork.run(({ endUsers }) =>
      endUsers.findByExternalId(ACME, 'user-100'),
    );
    expect(found).toEqual(ravi);
  });

  it('replaces the contact fields of an existing end user, keeping its id and createdAt', async () => {
    const { unitOfWork } = await open();
    const first = candidate('user-100');
    await unitOfWork.run(({ endUsers }) => endUsers.upsert(first));

    // PUT replaces: the fields the customer left out arrive as null and must be stored as null.
    const replacement = candidate('user-100', {
      email: normalizeEmail('ravi.new@acme.example'),
      phone: null,
      locale: null,
      timezone: 'UTC',
      createdAt: LATER,
    });
    const result = await unitOfWork.run(({ endUsers }) => endUsers.upsert(replacement));

    expect(result).toEqual({
      outcome: 'updated',
      endUser: {
        ...replacement,
        id: first.id,
        createdAt: FIRST_SEEN,
      },
    });
  });

  it('keeps two tenants’ users with the same external ID apart', async () => {
    const { unitOfWork } = await open();
    const acmeUser = candidate('shared-id', { email: normalizeEmail('acme@acme.example') });
    const globexUser = candidate(
      'shared-id',
      { email: normalizeEmail('globex@globex.example') },
      GLOBEX,
    );

    const results = await unitOfWork.run(async ({ endUsers }) => [
      await endUsers.upsert(acmeUser),
      await endUsers.upsert(globexUser),
    ]);

    // Both created: Globex's PUT did not overwrite Acme's user.
    expect(results.map((result) => result.outcome)).toEqual(['created', 'created']);
    const acmeFound = await unitOfWork.run(({ endUsers }) =>
      endUsers.findByExternalId(ACME, 'shared-id'),
    );
    expect(acmeFound?.email).toBe('acme@acme.example');
  });

  it('finds nothing for another tenant’s external ID', async () => {
    const { unitOfWork } = await open();
    await unitOfWork.run(({ endUsers }) => endUsers.upsert(candidate('acme-only')));

    const found = await unitOfWork.run(({ endUsers }) =>
      endUsers.findByExternalId(GLOBEX, 'acme-only'),
    );

    expect(found).toBeUndefined();
  });

  it('settles concurrent upserts of the same new user into one row, one created', async () => {
    const { prisma, unitOfWork } = await open();
    const PARALLEL_REQUESTS = 10;

    // Ten transactions, each with its own candidate id, as ten parallel PUTs would be. The
    // barrier holds every transaction open until all ten exist, then releases them into upsert
    // together. Without it they barely overlap: each one starts after the previous committed,
    // and even a naive "find, then insert if missing" passes (tried: it did). With it, that
    // naive version fails on the unique key; the real one settles into one row.
    const allOpen = barrier(PARALLEL_REQUESTS);
    const results = await Promise.all(
      Array.from({ length: PARALLEL_REQUESTS }, () =>
        unitOfWork.run(async ({ endUsers }) => {
          await allOpen();
          return endUsers.upsert(candidate('racing-user'));
        }),
      ),
    );

    const outcomes = results.map((result) => result.outcome);
    expect(outcomes.filter((outcome) => outcome === 'created')).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome === 'updated')).toHaveLength(PARALLEL_REQUESTS - 1);
    expect(new Set(results.map((result) => result.endUser.id)).size).toBe(1);
    expect(
      await prisma.endUser.count({ where: { organizationId: ACME, externalId: 'racing-user' } }),
    ).toBe(1);
  });

  it('deletes an end user with no notifications', async () => {
    const { unitOfWork } = await open();
    await unitOfWork.run(({ endUsers }) => endUsers.upsert(candidate('to-delete')));

    const removal = await unitOfWork.run(({ endUsers }) => endUsers.remove(ACME, 'to-delete'));

    expect(removal).toBe('deleted');
    expect(
      await unitOfWork.run(({ endUsers }) => endUsers.findByExternalId(ACME, 'to-delete')),
    ).toBeUndefined();
  });

  it('reports notFound when deleting another tenant’s end user, and leaves it alone', async () => {
    const { unitOfWork } = await open();
    await unitOfWork.run(({ endUsers }) => endUsers.upsert(candidate('acme-owned')));

    const removal = await unitOfWork.run(({ endUsers }) => endUsers.remove(GLOBEX, 'acme-owned'));

    expect(removal).toBe('notFound');
    expect(
      await unitOfWork.run(({ endUsers }) => endUsers.findByExternalId(ACME, 'acme-owned')),
    ).toBeDefined();
  });

  it('refuses to delete an end user who has notifications, and keeps them', async () => {
    const { unitOfWork } = await open();
    await unitOfWork.run(({ notifications }) => notifications.add(newNotification()));

    await expect(
      unitOfWork.run(({ endUsers }) => endUsers.remove(ACME, ASHA_EXTERNAL_ID)),
    ).rejects.toBeInstanceOf(EndUserHasNotificationsError);
    expect(
      await unitOfWork.run(({ endUsers }) => endUsers.findByExternalId(ACME, ASHA_EXTERNAL_ID)),
    ).toBeDefined();
  });
});
