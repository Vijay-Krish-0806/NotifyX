/**
 * A UnitOfWork that keeps rows in memory, for API tests that need storage but not Postgres
 * (`pnpm test` runs without Docker).
 *
 * It copies the rules the API relies on (a taken email throws EmailAlreadyRegisteredError; a
 * token is revoked only if still active; API keys are filtered by organization), but NOT
 * transactions or concurrency: a write before a throw stays written, and nothing runs in
 * parallel. Atomicity and the real constraints are proven against Postgres in
 * packages/infrastructure's integration tests.
 *
 * Only the account and API key repositories are implemented; the others reject so that a test that starts
 * using them fails loudly instead of silently storing nothing.
 */
import {
  type ApiKey,
  type ApiKeyRepository,
  EmailAlreadyRegisteredError,
  type EmailAddress,
  type Member,
  type MemberRepository,
  type Organization,
  type OrganizationRepository,
  type RefreshToken,
  type RefreshTokenRepository,
  type TransactionalRepositories,
  type UnitOfWork,
} from '@notifyx/core';

export class InMemoryUnitOfWork implements UnitOfWork {
  readonly organizations = new Map<string, Organization>();
  readonly membersByEmail = new Map<EmailAddress, Member>();
  readonly refreshTokens = new Map<string, RefreshToken>();
  readonly apiKeys = new Map<string, ApiKey>();

  run<Result>(work: (repositories: TransactionalRepositories) => Promise<Result>): Promise<Result> {
    return work({
      organizations: this.organizationRepository,
      members: this.memberRepository,
      refreshTokens: this.refreshTokenRepository,
      apiKeys: this.apiKeyRepository,
      notifications: {
        add: unsupported('notifications'),
        findById: unsupported('notifications'),
      },
      deliveries: { save: unsupported('deliveries'), findById: unsupported('deliveries') },
      // Implemented in M4 step 1b, together with the /v1/end-users routes that use it.
      endUsers: {
        upsert: unsupported('endUsers'),
        findByExternalId: unsupported('endUsers'),
        remove: unsupported('endUsers'),
      },
    });
  }

  private readonly organizationRepository: OrganizationRepository = {
    add: (organization) => {
      this.organizations.set(organization.id, organization);
      return Promise.resolve();
    },
    findById: (id) => Promise.resolve(this.organizations.get(id)),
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
    findInOrganization: (organizationId, id) =>
      Promise.resolve(
        [...this.membersByEmail.values()].find(
          (member) => member.id === id && member.organizationId === organizationId,
        ),
      ),
  };

  private readonly refreshTokenRepository: RefreshTokenRepository = {
    add: (token) => {
      this.refreshTokens.set(token.id, token);
      return Promise.resolve();
    },
    findByHash: (tokenHash) => {
      const token = [...this.refreshTokens.values()].find((t) => t.tokenHash === tokenHash);
      const owner = [...this.membersByEmail.values()].find((m) => m.id === token?.memberId);
      return Promise.resolve(
        token === undefined || owner === undefined
          ? undefined
          : { token, organizationId: owner.organizationId },
      );
    },
    revokeIfActive: (id, at) => {
      const token = this.refreshTokens.get(id);
      if (token === undefined || token.revokedAt !== undefined) return Promise.resolve(false);
      this.refreshTokens.set(id, { ...token, revokedAt: at });
      return Promise.resolve(true);
    },
    revokeFamily: (familyId, at) => {
      let revoked = 0;
      for (const token of this.refreshTokens.values()) {
        if (token.familyId === familyId && token.revokedAt === undefined) {
          this.refreshTokens.set(token.id, { ...token, revokedAt: at });
          revoked += 1;
        }
      }
      return Promise.resolve(revoked);
    },
  };

  private readonly apiKeyRepository: ApiKeyRepository = {
    add: (key) => {
      this.apiKeys.set(key.id, key);
      return Promise.resolve();
    },
    listByOrganization: (organizationId) =>
      Promise.resolve(
        [...this.apiKeys.values()]
          .filter((key) => key.organizationId === organizationId)
          .sort(
            (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id),
          ),
      ),
    revoke: (organizationId, id, at) => {
      const key = this.apiKeys.get(id);
      // The tenant filter, as in the real adapter: another organization's key is "not found".
      if (key?.organizationId !== organizationId) return Promise.resolve('notFound');
      if (key.revokedAt !== undefined) return Promise.resolve('alreadyRevoked');
      this.apiKeys.set(id, { ...key, revokedAt: at });
      return Promise.resolve('revoked');
    },
    findByPrefix: (keyPrefix) =>
      Promise.resolve([...this.apiKeys.values()].find((key) => key.keyPrefix === keyPrefix)),
    recordLastUsed: (id, at) => {
      const key = this.apiKeys.get(id);
      if (key !== undefined && (key.lastUsedAt === undefined || key.lastUsedAt < at)) {
        this.apiKeys.set(id, { ...key, lastUsedAt: at });
      }
      return Promise.resolve();
    },
  };
}

function unsupported(repository: string): () => Promise<never> {
  return () =>
    Promise.reject(new Error(`InMemoryUnitOfWork does not implement the ${repository} repository`));
}
