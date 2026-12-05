/**
 * RefreshTokenRepository (a core port) implemented with Prisma. Built only by PrismaUnitOfWork:
 * rotation reads a token, revokes it and inserts its successor, and those three must commit or
 * roll back together.
 */
import {
  type OwnedRefreshToken,
  type RefreshToken,
  type RefreshTokenFamilyId,
  type RefreshTokenId,
  type RefreshTokenRepository,
  toMemberId,
  toOrganizationId,
  toRefreshTokenFamilyId,
  toRefreshTokenId,
} from '@notifyx/core';
import type { Prisma } from '../generated/prisma/client.js';

export class PrismaRefreshTokenRepository implements RefreshTokenRepository {
  constructor(private readonly db: Prisma.TransactionClient) {}

  async add(token: RefreshToken): Promise<void> {
    await this.db.refreshToken.create({
      data: {
        id: token.id,
        memberId: token.memberId,
        familyId: token.familyId,
        tokenHash: token.tokenHash,
        expiresAt: token.expiresAt,
        revokedAt: token.revokedAt ?? null,
        createdAt: token.createdAt,
      },
    });
  }

  async findByHash(tokenHash: string): Promise<OwnedRefreshToken | undefined> {
    // One query: the token by its unique hash, joined to its member for the organization.
    const row = await this.db.refreshToken.findUnique({
      where: { tokenHash },
      include: { member: { select: { organizationId: true } } },
    });
    if (row === null) return undefined;

    return {
      token: {
        id: toRefreshTokenId(row.id),
        memberId: toMemberId(row.memberId),
        familyId: toRefreshTokenFamilyId(row.familyId),
        tokenHash: row.tokenHash,
        expiresAt: row.expiresAt,
        revokedAt: row.revokedAt ?? undefined,
        createdAt: row.createdAt,
      },
      organizationId: toOrganizationId(row.member.organizationId),
    };
  }

  async revokeIfActive(id: RefreshTokenId, at: Date): Promise<boolean> {
    // UPDATE ... WHERE id = $1 AND revoked_at IS NULL: a compare-and-set in one statement.
    // If two transactions race on the same row, Postgres makes the second wait for the first's
    // row lock, then re-checks the WHERE against the committed row: revoked_at is no longer
    // NULL, so it updates 0 rows. Exactly one caller sees count 1.
    const { count } = await this.db.refreshToken.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt: at },
    });
    return count === 1;
  }

  async revokeFamily(familyId: RefreshTokenFamilyId, at: Date): Promise<number> {
    // Only active ones: a token revoked earlier keeps its original revoked_at, which records
    // when it was really used. Overwriting it would erase that history.
    const { count } = await this.db.refreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: at },
    });
    return count;
  }
}
