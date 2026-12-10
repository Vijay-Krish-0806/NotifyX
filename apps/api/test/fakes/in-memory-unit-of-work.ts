/**
 * A UnitOfWork that keeps rows in memory, for API tests that need storage but not Postgres
 * (`pnpm test` runs without Docker).
 *
 * It copies the rules the API relies on (a taken email throws EmailAlreadyRegisteredError; a
 * token is revoked only if still active; API keys, end users and templates are filtered by
 * organization; an end user with notifications or a used template cannot be deleted; a template
 * version is added only on top of the current one), but NOT
 * transactions or concurrency: a write before a throw stays written, and nothing runs in
 * parallel. Atomicity and the real constraints are proven against Postgres in
 * packages/infrastructure's integration tests.
 *
 * Only the account, API key, end-user and template repositories are implemented; the others reject so that a
 * test that starts using them fails loudly instead of silently storing nothing.
 */
import {
  type ApiKey,
  type ApiKeyRepository,
  EmailAlreadyRegisteredError,
  type EmailAddress,
  type EndUser,
  EndUserHasNotificationsError,
  type EndUserId,
  type EndUserRepository,
  type Member,
  type MemberRepository,
  type Organization,
  type OrganizationRepository,
  type RefreshToken,
  type RefreshTokenRepository,
  type Template,
  TemplateAlreadyExistsError,
  type TemplateId,
  TemplateInUseError,
  type TemplateRepository,
  type TemplateVersion,
  TemplateVersionConflictError,
  type TransactionalRepositories,
  type UnitOfWork,
} from '@notifyx/core';

export class InMemoryUnitOfWork implements UnitOfWork {
  readonly organizations = new Map<string, Organization>();
  readonly membersByEmail = new Map<EmailAddress, Member>();
  readonly refreshTokens = new Map<string, RefreshToken>();
  readonly apiKeys = new Map<string, ApiKey>();
  /** Keyed by endUserKey(organizationId, externalId), the real table's unique key. */
  readonly endUsers = new Map<string, EndUser>();
  /**
   * End users whom notifications point at. Notifications are not stored here, so a test marks a
   * person directly to stand in for the foreign key that blocks the delete in Postgres.
   */
  readonly endUsersWithNotifications = new Set<EndUserId>();
  readonly templates = new Map<TemplateId, Template>();
  readonly templateVersions: TemplateVersion[] = [];
  /** Templates that deliveries were rendered with: stands in for the FK that blocks a delete. */
  readonly templatesInUse = new Set<TemplateId>();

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
      // Sending arrives in the API in M4 step 4b.
      deliveryAttempts: { add: unsupported('deliveryAttempts') },
      endUsers: this.endUserRepository,
      templates: this.templateRepository,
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

  private readonly endUserRepository: EndUserRepository = {
    upsert: (candidate) => {
      const key = endUserKey(candidate.organizationId, candidate.externalId);
      const stored = this.endUsers.get(key);
      if (stored === undefined) {
        this.endUsers.set(key, candidate);
        return Promise.resolve({ outcome: 'created', endUser: candidate });
      }
      // As in the real adapter: contact fields replaced, id and createdAt kept.
      const endUser: EndUser = { ...candidate, id: stored.id, createdAt: stored.createdAt };
      this.endUsers.set(key, endUser);
      return Promise.resolve({ outcome: 'updated', endUser });
    },
    findByExternalId: (organizationId, externalId) =>
      Promise.resolve(this.endUsers.get(endUserKey(organizationId, externalId))),
    remove: (organizationId, externalId) => {
      const key = endUserKey(organizationId, externalId);
      const stored = this.endUsers.get(key);
      if (stored === undefined) return Promise.resolve('notFound');
      if (this.endUsersWithNotifications.has(stored.id)) {
        return Promise.reject(new EndUserHasNotificationsError());
      }
      this.endUsers.delete(key);
      return Promise.resolve('deleted');
    },
  };

  private readonly templateRepository: TemplateRepository = {
    findCurrentForEvent: unsupported('templates.findCurrentForEvent'),
    add: (template, version) => {
      // The real unique key: (organization, key, channel).
      const taken = [...this.templates.values()].some(
        (stored) =>
          stored.organizationId === template.organizationId &&
          stored.key === template.key &&
          stored.channel === template.channel,
      );
      if (taken) return Promise.reject(new TemplateAlreadyExistsError());
      this.templates.set(template.id, template);
      this.templateVersions.push(version);
      return Promise.resolve();
    },
    addVersion: (version) => {
      const template = this.templates.get(version.templateId);
      // The real adapter's conditional UPDATE: only on top of the version the edit started from.
      if (
        template?.organizationId !== version.organizationId ||
        template.currentVersion !== version.version - 1
      ) {
        return Promise.reject(
          new TemplateVersionConflictError(version.templateId, version.version - 1),
        );
      }
      this.templates.set(template.id, { ...template, currentVersion: version.version });
      this.templateVersions.push(version);
      return Promise.resolve();
    },
    findById: (organizationId, id) => Promise.resolve(this.ownTemplate(organizationId, id)),
    list: (organizationId) =>
      Promise.resolve(
        [...this.templates.values()]
          .filter((template) => template.organizationId === organizationId)
          .sort((a, b) => a.key.localeCompare(b.key) || a.channel.localeCompare(b.channel)),
      ),
    findVersion: (organizationId, templateId, version) =>
      Promise.resolve(
        this.templateVersions.find(
          (stored) =>
            stored.organizationId === organizationId &&
            stored.templateId === templateId &&
            stored.version === version,
        ),
      ),
    listVersions: (organizationId, templateId) =>
      Promise.resolve(
        this.templateVersions
          .filter(
            (stored) =>
              stored.organizationId === organizationId && stored.templateId === templateId,
          )
          .sort((a, b) => b.version - a.version),
      ),
    remove: (organizationId, id) => {
      if (this.ownTemplate(organizationId, id) === undefined) return Promise.resolve('notFound');
      if (this.templatesInUse.has(id)) return Promise.reject(new TemplateInUseError());
      this.templates.delete(id);
      // Versions go with it, as with the real ON DELETE CASCADE.
      const kept = this.templateVersions.filter((stored) => stored.templateId !== id);
      this.templateVersions.splice(0, this.templateVersions.length, ...kept);
      return Promise.resolve('deleted');
    },
  };

  /** The tenant filter, as in the real adapter: another organization's template is not found. */
  private ownTemplate(organizationId: string, id: TemplateId): Template | undefined {
    const template = this.templates.get(id);
    return template?.organizationId === organizationId ? template : undefined;
  }
}

/** The organization is part of the key, as in the real unique index: tenants never collide. */
function endUserKey(organizationId: string, externalId: string): string {
  return `${organizationId} ${externalId}`;
}

function unsupported(repository: string): () => Promise<never> {
  return () =>
    Promise.reject(new Error(`InMemoryUnitOfWork does not implement the ${repository} repository`));
}
