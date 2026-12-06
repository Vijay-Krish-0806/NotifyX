/**
 * ApiKeyRepository (a core port) implemented with Prisma. Built only by PrismaUnitOfWork.
 *
 * Every query the console uses has `organizationId` in its WHERE clause. That filter is the
 * tenant boundary: without it, revoking by ID alone would let any member revoke any tenant's key
 * by guessing (or reading in a log) its ID. The two gateway methods at the end run before a
 * tenant is known: the key itself is what identifies it.
 */
import {
  type ApiKey,
  type ApiKeyId,
  type ApiKeyRepository,
  type ApiKeyRevocation,
  type OrganizationId,
  toApiKeyId,
  toOrganizationId,
} from '@notifyx/core';
import type { Prisma } from '../generated/prisma/client.js';

type ApiKeyRow = Prisma.ApiKeyGetPayload<object>;

export class PrismaApiKeyRepository implements ApiKeyRepository {
  constructor(private readonly db: Prisma.TransactionClient) {}

  async add(key: ApiKey): Promise<void> {
    await this.db.apiKey.create({
      data: {
        id: key.id,
        organizationId: key.organizationId,
        name: key.name,
        keyPrefix: key.keyPrefix,
        keyHash: key.keyHash,
        lastUsedAt: key.lastUsedAt ?? null,
        revokedAt: key.revokedAt ?? null,
        createdAt: key.createdAt,
      },
    });
  }

  async listByOrganization(organizationId: OrganizationId): Promise<ApiKey[]> {
    // Served by the index (organization_id, created_at): Postgres reads only this tenant's
    // entries, already in order, instead of scanning and sorting the whole table.
    const rows = await this.db.apiKey.findMany({
      where: { organizationId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return rows.map(toApiKey);
  }

  async revoke(organizationId: OrganizationId, id: ApiKeyId, at: Date): Promise<ApiKeyRevocation> {
    // Two statements instead of one, to keep the first revoked_at (see the port). Both run in
    // the caller's transaction.
    const { count } = await this.db.apiKey.updateMany({
      where: { id, organizationId, revokedAt: null },
      data: { revokedAt: at },
    });
    if (count === 1) return 'revoked';

    // Nothing changed: either the key was already revoked, or this tenant has no key with
    // this ID.
    const existing = await this.db.apiKey.count({ where: { id, organizationId } });
    return existing === 1 ? 'alreadyRevoked' : 'notFound';
  }

  async findByPrefix(keyPrefix: string): Promise<ApiKey | undefined> {
    // The unique index on key_prefix makes this one index lookup, whatever the table's size.
    const row = await this.db.apiKey.findUnique({ where: { keyPrefix } });
    return row === null ? undefined : toApiKey(row);
  }

  async recordLastUsed(id: ApiKeyId, at: Date): Promise<void> {
    // updateMany, not update: "0 rows" (a later time is already stored) is a normal outcome
    // here, and update would throw for it.
    await this.db.apiKey.updateMany({
      where: { id, OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: at } }] },
      data: { lastUsedAt: at },
    });
  }
}

function toApiKey(row: ApiKeyRow): ApiKey {
  return {
    id: toApiKeyId(row.id),
    organizationId: toOrganizationId(row.organizationId),
    name: row.name,
    keyPrefix: row.keyPrefix,
    keyHash: row.keyHash,
    lastUsedAt: row.lastUsedAt ?? undefined,
    revokedAt: row.revokedAt ?? undefined,
    createdAt: row.createdAt,
  };
}
