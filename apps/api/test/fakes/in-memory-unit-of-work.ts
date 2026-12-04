/**
 * A UnitOfWork that keeps rows in memory, for API tests that need storage but not Postgres
 * (`pnpm test` runs without Docker).
 *
 * It copies the rules the API relies on (a taken email throws EmailAlreadyRegisteredError), but
 * NOT transactions: a write before a throw stays written. Atomicity and the real constraint are
 * proven against Postgres in packages/infrastructure's integration tests.
 *
 * Only the account repositories are implemented; the others reject so that a test that starts
 * using them fails loudly instead of silently storing nothing.
 */
import {
  EmailAlreadyRegisteredError,
  type EmailAddress,
  type Member,
  type MemberRepository,
  type Organization,
  type OrganizationRepository,
  type TransactionalRepositories,
  type UnitOfWork,
} from '@notifyx/core';

export class InMemoryUnitOfWork implements UnitOfWork {
  readonly organizations = new Map<string, Organization>();
  readonly membersByEmail = new Map<EmailAddress, Member>();

  run<Result>(work: (repositories: TransactionalRepositories) => Promise<Result>): Promise<Result> {
    return work({
      organizations: this.organizationRepository,
      members: this.memberRepository,
      notifications: {
        add: unsupported('notifications'),
        findById: unsupported('notifications'),
      },
      deliveries: { save: unsupported('deliveries'), findById: unsupported('deliveries') },
    });
  }

  private readonly organizationRepository: OrganizationRepository = {
    add: (organization) => {
      this.organizations.set(organization.id, organization);
      return Promise.resolve();
    },
  };

  private readonly memberRepository: MemberRepository = {
    add: (member) => {
      if (this.membersByEmail.has(member.email)) {
        return Promise.reject(new EmailAlreadyRegisteredError());
      }
      this.membersByEmail.set(member.email, member);
      return Promise.resolve();
    },
    findByEmail: (email) => Promise.resolve(this.membersByEmail.get(email)),
  };
}

function unsupported(repository: string): () => Promise<never> {
  return () =>
    Promise.reject(new Error(`InMemoryUnitOfWork does not implement the ${repository} repository`));
}
