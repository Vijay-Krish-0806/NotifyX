/**
 * UnitOfWork (a core port) implemented with a Prisma interactive transaction.
 *
 * `prisma.$transaction(callback)` borrows one connection from the pool, sends BEGIN, and hands
 * the callback a client (`tx`) bound to that connection. When the callback's promise resolves
 * Prisma sends COMMIT; when it rejects, ROLLBACK, and the same error is rethrown to the caller.
 * Every repository below is built on `tx`, so whatever a use case writes through them commits or
 * rolls back as one.
 *
 * This class is the only way to get a repository: the repository classes are not exported from
 * the package. A repository on the plain client would run each statement in its own
 * transaction, and a crash between a delivery's row and its event would break hard rule 5.
 *
 * Rules for the work passed to `run`:
 * - Keep it short and do no network calls inside (no provider API, no Kafka). The transaction
 *   holds a connection and row locks until it ends, and Prisma aborts it after 5 seconds (its
 *   default `timeout`), rolling everything back.
 * - Do not call `run` again inside it. That opens a second, independent transaction on another
 *   connection, and its writes commit even if the outer one rolls back.
 */
import type { TransactionalRepositories, UnitOfWork } from '@notifyx/core';
import type { PrismaClient } from '../generated/prisma/client.js';
import {
  PrismaMemberRepository,
  PrismaOrganizationRepository,
} from './prisma-account.repositories.js';
import { PrismaApiKeyRepository } from './prisma-api-key.repository.js';
import { PrismaDeliveryAttemptRepository } from './prisma-delivery-attempt.repository.js';
import { PrismaDeliveryRepository } from './prisma-delivery.repository.js';
import { PrismaEndUserRepository } from './prisma-end-user.repository.js';
import { PrismaNotificationRepository } from './prisma-notification.repository.js';
import { PrismaRefreshTokenRepository } from './prisma-refresh-token.repository.js';
import { PrismaTemplateRepository } from './prisma-template.repository.js';

export class PrismaUnitOfWork implements UnitOfWork {
  constructor(private readonly prisma: PrismaClient) {}

  async run<Result>(
    work: (repositories: TransactionalRepositories) => Promise<Result>,
  ): Promise<Result> {
    return this.prisma.$transaction(async (tx) =>
      work({
        notifications: new PrismaNotificationRepository(tx),
        deliveries: new PrismaDeliveryRepository(tx),
        deliveryAttempts: new PrismaDeliveryAttemptRepository(tx),
        organizations: new PrismaOrganizationRepository(tx),
        members: new PrismaMemberRepository(tx),
        refreshTokens: new PrismaRefreshTokenRepository(tx),
        apiKeys: new PrismaApiKeyRepository(tx),
        endUsers: new PrismaEndUserRepository(tx),
        templates: new PrismaTemplateRepository(tx),
      }),
    );
  }
}
