/**
 * Port: runs several repository writes as one database transaction (the Unit of Work pattern).
 *
 * The problem it solves: creating a notification writes a notification row, a delivery row per
 * channel and one event per delivery. If the process dies after the second write, the database
 * holds half a request. A transaction makes it all or nothing. But a transaction is a database
 * thing (a Prisma transaction client, a pg connection with BEGIN), and core may not know about
 * either.
 *
 * So core describes only the shape: "run this function; give it repositories that belong to one
 * transaction; commit if it succeeds, roll back if it throws." The Prisma adapter (M2 step 7)
 * opens the transaction and builds repositories bound to it. A use case reads like this, with
 * no ORM in sight:
 *
 *   await unitOfWork.run(async ({ notifications, deliveries }) => {
 *     await notifications.add(notification);
 *     await deliveries.save(emailDelivery);
 *   });
 */
import type { MemberRepository, OrganizationRepository } from './account-repositories.js';
import type { ApiKeyRepository } from './api-key-repository.js';
import type { DeliveryAttemptRepository } from './delivery-attempt-repository.js';
import type { DeliveryRepository } from './delivery-repository.js';
import type { EndUserRepository } from './end-user-repository.js';
import type { NotificationRepository } from './notification-repository.js';
import type { RefreshTokenRepository } from './refresh-token-repository.js';
import type { TemplateRepository } from './template-repository.js';

/** The repositories available inside one transaction. All of them share it. */
export interface TransactionalRepositories {
  readonly notifications: NotificationRepository;
  readonly deliveries: DeliveryRepository;
  readonly deliveryAttempts: DeliveryAttemptRepository;
  readonly organizations: OrganizationRepository;
  readonly members: MemberRepository;
  readonly refreshTokens: RefreshTokenRepository;
  readonly apiKeys: ApiKeyRepository;
  readonly endUsers: EndUserRepository;
  readonly templates: TemplateRepository;
}

export interface UnitOfWork {
  /**
   * Runs `work` in one transaction and returns its result.
   *
   * - `work` resolves: everything it wrote is committed together.
   * - `work` throws: everything is rolled back and the same error is rethrown, never swallowed.
   *
   * Use only the repositories passed to `work`. A repository obtained elsewhere writes outside
   * the transaction, and those writes survive a rollback.
   *
   * After a rollback, entities used inside may already be marked saved even though nothing was
   * committed. Throw them away and load them again before retrying.
   */
  run<Result>(work: (repositories: TransactionalRepositories) => Promise<Result>): Promise<Result>;
}
