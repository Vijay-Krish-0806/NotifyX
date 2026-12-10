/**
 * DeliveryAttemptRepository (a core port) implemented with Prisma. Built only by
 * PrismaUnitOfWork, so the attempt is committed together with the delivery's status change.
 *
 * Insert only. There is deliberately no update or delete: an attempt is a record of what a
 * provider answered, and history that can be edited is not evidence.
 */
import type { DeliveryAttempt, DeliveryAttemptRepository } from '@notifyx/core';
import type { Prisma } from '../generated/prisma/client.js';

export class PrismaDeliveryAttemptRepository implements DeliveryAttemptRepository {
  constructor(private readonly db: Prisma.TransactionClient) {}

  async add(attempt: DeliveryAttempt): Promise<void> {
    // A second "attempt 1" for the same delivery fails on the unique key
    // (organization_id, delivery_id, attempt_no) and rolls back the whole transaction, status
    // change included. It is not translated into a domain error: in M4 it can only be a bug,
    // and from M5 the consumer's own duplicate check runs before this.
    await this.db.deliveryAttempt.create({
      data: {
        id: attempt.id,
        organizationId: attempt.organizationId,
        deliveryId: attempt.deliveryId,
        provider: attempt.provider,
        attemptNo: attempt.attemptNo,
        outcome: attempt.outcome,
        errorCode: attempt.errorCode,
        retryable: attempt.retryable,
        latencyMs: attempt.latencyMs,
        createdAt: attempt.createdAt,
      },
    });
  }
}
