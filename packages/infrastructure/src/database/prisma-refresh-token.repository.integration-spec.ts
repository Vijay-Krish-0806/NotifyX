import {
  type Member,
  normalizeEmail,
  type RefreshToken,
  type RefreshTokenFamilyId,
  toMemberId,
  toOrganizationId,
  toRefreshTokenFamilyId,
  toRefreshTokenId,
} from '@notifyx/core';
import { describe, expect, it } from 'vitest';
import { openTestDatabase } from '../../test/test-database.js';
import { UuidV7IdGenerator } from '../uuid-v7-id-generator.js';
import { PrismaUnitOfWork } from './prisma-unit-of-work.js';

const ids = new UuidV7IdGenerator();
const CREATED = new Date('2026-12-05T10:00:00.000Z');
const EXPIRES = new Date('2027-01-04T10:00:00.000Z');
const LATER = new Date('2026-12-05T11:00:00.000Z');

/** A fresh database with one organization and member, since every token belongs to a member. */
async function withMember() {
  const prisma = await openTestDatabase();
  const unitOfWork = new PrismaUnitOfWork(prisma);
  const organizationId = toOrganizationId(ids.newId());
  const member: Member = {
    id: toMemberId(ids.newId()),
    organizationId,
    email: normalizeEmail('peter@initech.example'),
    passwordHash: '$argon2id$v=19$m=8,t=1,p=1$c2FsdHNhbHRzYWx0c2FsdA$aGFzaA',
    createdAt: CREATED,
  };
  await unitOfWork.run(async ({ organizations, members }) => {
    await organizations.add({ id: organizationId, name: 'Initech', createdAt: CREATED });
    await members.add(member);
  });
  return { prisma, unitOfWork, member };
}

function newToken(
  member: Member,
  familyId: RefreshTokenFamilyId = toRefreshTokenFamilyId(ids.newId()),
): RefreshToken {
  return {
    id: toRefreshTokenId(ids.newId()),
    memberId: member.id,
    familyId,
    tokenHash: `sha256-of-${ids.newId()}`,
    expiresAt: EXPIRES,
    revokedAt: undefined,
    createdAt: CREATED,
  };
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

describe('PrismaRefreshTokenRepository', () => {
  it('finds a stored token by its hash, with its member’s organization', async () => {
    const { unitOfWork, member } = await withMember();
    const token = newToken(member);
    await unitOfWork.run(({ refreshTokens }) => refreshTokens.add(token));

    const found = await unitOfWork.run(({ refreshTokens }) =>
      refreshTokens.findByHash(token.tokenHash),
    );

    expect(found).toEqual({ token, organizationId: member.organizationId });
  });

  it('finds nothing for a hash nobody stored', async () => {
    const { unitOfWork } = await withMember();

    const found = await unitOfWork.run(({ refreshTokens }) =>
      refreshTokens.findByHash('sha256-of-nothing'),
    );

    expect(found).toBeUndefined();
  });

  it('revokes an active token once, and reports the second attempt as a loss', async () => {
    const { unitOfWork, member } = await withMember();
    const token = newToken(member);
    await unitOfWork.run(({ refreshTokens }) => refreshTokens.add(token));

    const first = await unitOfWork.run(({ refreshTokens }) =>
      refreshTokens.revokeIfActive(token.id, LATER),
    );
    const second = await unitOfWork.run(({ refreshTokens }) =>
      refreshTokens.revokeIfActive(token.id, LATER),
    );

    expect([first, second]).toEqual([true, false]);
  });

  it('lets exactly one of two concurrent transactions revoke the same token', async () => {
    const { unitOfWork, member } = await withMember();
    const token = newToken(member);
    await unitOfWork.run(({ refreshTokens }) => refreshTokens.add(token));

    // The rotation race, for real: both transactions read "not revoked", and only then does
    // either try to revoke. The barrier forces that order; without it the second transaction
    // usually starts after the first has committed, and there is no race to test.
    const bothHaveRead = barrier(2);
    const attempt = () =>
      unitOfWork.run(async ({ refreshTokens }) => {
        const found = await refreshTokens.findByHash(token.tokenHash);
        await bothHaveRead();
        const sawActive = found !== undefined && found.token.revokedAt === undefined;
        return { sawActive, won: await refreshTokens.revokeIfActive(token.id, LATER) };
      });
    const results = await Promise.all([attempt(), attempt()]);

    expect(results.map((result) => result.sawActive)).toEqual([true, true]);
    expect(results.filter((result) => result.won)).toHaveLength(1);
  });

  it('revokes the active tokens of one family only, keeping earlier revocation times', async () => {
    const { prisma, unitOfWork, member } = await withMember();
    const familyId = toRefreshTokenFamilyId(ids.newId());
    const rotated = { ...newToken(member, familyId), revokedAt: CREATED };
    const current = newToken(member, familyId);
    const otherLogin = newToken(member);
    await unitOfWork.run(async ({ refreshTokens }) => {
      await refreshTokens.add(rotated);
      await refreshTokens.add(current);
      await refreshTokens.add(otherLogin);
    });

    const revoked = await unitOfWork.run(({ refreshTokens }) =>
      refreshTokens.revokeFamily(familyId, LATER),
    );

    const revokedAt = async (id: string) =>
      (await prisma.refreshToken.findUniqueOrThrow({ where: { id } })).revokedAt;
    expect(revoked).toBe(1);
    expect(await revokedAt(rotated.id)).toEqual(CREATED);
    expect(await revokedAt(current.id)).toEqual(LATER);
    expect(await revokedAt(otherLogin.id)).toBeNull();
  });

  it('refuses two tokens with the same hash', async () => {
    const { unitOfWork, member } = await withMember();
    const token = newToken(member);
    await unitOfWork.run(({ refreshTokens }) => refreshTokens.add(token));

    const duplicate = unitOfWork.run(({ refreshTokens }) =>
      refreshTokens.add({ ...newToken(member), tokenHash: token.tokenHash }),
    );

    await expect(duplicate).rejects.toMatchObject({ code: 'P2002' });
  });
});
