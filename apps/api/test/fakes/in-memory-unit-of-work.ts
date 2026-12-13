/**
 * A UnitOfWork that keeps rows in memory, for API tests that need storage but not Postgres
 * (`pnpm test` runs without Docker).
 *
 * It copies the rules the API relies on (a taken email throws EmailAlreadyRegisteredError; a
 * token is revoked only if still active; every lookup is filtered by organization; an end user
 * with notifications or a used template cannot be deleted; a template version is added only on
 * top of the current one; a delivery is saved only from the version it was read at), but NOT
 * transactions or concurrency: a write before a throw stays written, and nothing runs in
 * parallel. Atomicity and the real constraints are proven against Postgres in
 * packages/infrastructure's integration tests.
 */
import {
  type ApiKey,
  Channel,
  Delivery,
  type DeliveryAttempt,
  DeliveryConcurrentUpdateError,
  type DeliveryEvent,
  type DeliveryId,
  type DeliverySnapshot,
  type ApiKeyRepository,
  EmailAlreadyRegisteredError,
  type EmailAddress,
  type EndUser,
  EndUserHasNotificationsError,
  type EndUserId,
  type EndUserRepository,
  type Member,
  type MemberRepository,
  type Notification,
  type NotificationId,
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
  type DeliveryAttemptRepository,
  type DeliveryRepository,
  type NotificationRepository,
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
  readonly notifications = new Map<NotificationId, Notification>();
  /** Each delivery as last saved, with the version a save must start from. */
  readonly deliveries = new Map<DeliveryId, { snapshot: DeliverySnapshot; version: number }>();
  /** The timeline: every event any save wrote, in order. */
  readonly deliveryEvents: DeliveryEvent[] = [];
  readonly deliveryAttempts: DeliveryAttempt[] = [];

  run<Result>(work: (repositories: TransactionalRepositories) => Promise<Result>): Promise<Result> {
    return work({
      organizations: this.organizationRepository,
      members: this.memberRepository,
      refreshTokens: this.refreshTokenRepository,
      apiKeys: this.apiKeyRepository,
      notifications: this.notificationRepository,
      deliveries: this.deliveryRepository,
      deliveryAttempts: this.deliveryAttemptRepository,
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
    findCurrentForEvent: (organizationId, key) =>
      Promise.resolve(
        [...this.templates.values()]
          .filter((template) => template.organizationId === organizationId && template.key === key)
          // Postgres sorts an enum by its declared order (email, sms, push, in_app), not
          // alphabetically; the response lists deliveries in this order.
          .sort((a, b) => CHANNEL_ORDER.indexOf(a.channel) - CHANNEL_ORDER.indexOf(b.channel))
          .flatMap((template) => {
            const version = this.templateVersions.find(
              (stored) =>
                stored.templateId === template.id && stored.version === template.currentVersion,
            );
            return version === undefined ? [] : [{ template, version }];
          }),
      ),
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

  private readonly notificationRepository: NotificationRepository = {
    add: (notification) => {
      // The unique (organization_id, idempotency_key): a taken key writes nothing.
      const key = notification.idempotency?.key;
      if (key !== undefined && this.findByKey(notification.organizationId, key) !== undefined) {
        return Promise.resolve('idempotency_key_taken');
      }
      this.notifications.set(notification.id, notification);
      // The FK notifications -> end_users (RESTRICT): this person can no longer be deleted.
      this.endUsersWithNotifications.add(notification.endUserId);
      return Promise.resolve('added');
    },
    findByIdempotencyKey: (organizationId, key) =>
      Promise.resolve(this.findByKey(organizationId, key)),
    findById: (organizationId, id) => {
      const notification = this.notifications.get(id);
      return Promise.resolve(
        notification?.organizationId === organizationId ? notification : undefined,
      );
    },
  };

  private readonly deliveryRepository: DeliveryRepository = {
    save: (delivery) => {
      const snapshot = delivery.snapshot();
      const stored = this.deliveries.get(snapshot.id);
      // The real adapter's version check: insert when never saved, otherwise update only the
      // version it was read at.
      const expected = delivery.savedVersion;
      if (
        (expected === null) !== (stored === undefined) ||
        (stored && stored.version !== expected)
      ) {
        return Promise.reject(new DeliveryConcurrentUpdateError(snapshot.id, expected ?? 0));
      }
      const version = (expected ?? 0) + 1;
      this.deliveries.set(snapshot.id, { snapshot, version });
      this.deliveryEvents.push(...delivery.unsavedEvents);
      // The FK deliveries -> template_versions: the template can no longer be deleted.
      const rendered = this.templateVersions.find((v) => v.id === snapshot.templateVersionId);
      if (rendered !== undefined) this.templatesInUse.add(rendered.templateId);
      delivery.markSaved(version);
      return Promise.resolve();
    },
    findById: (organizationId, id) => {
      const stored = this.deliveries.get(id);
      return Promise.resolve(
        stored?.snapshot.organizationId === organizationId
          ? Delivery.restore(stored.snapshot, stored.version)
          : undefined,
      );
    },
    findByNotification: (organizationId, notificationId) =>
      Promise.resolve(
        [...this.deliveries.values()]
          .filter(
            ({ snapshot }) =>
              snapshot.organizationId === organizationId &&
              snapshot.notificationId === notificationId,
          )
          // Channel order, as Postgres sorts the enum.
          .sort(
            (a, b) =>
              CHANNEL_ORDER.indexOf(a.snapshot.channel) - CHANNEL_ORDER.indexOf(b.snapshot.channel),
          )
          .map(({ snapshot, version }) => Delivery.restore(snapshot, version)),
      ),
  };

  private readonly deliveryAttemptRepository: DeliveryAttemptRepository = {
    add: (attempt) => {
      this.deliveryAttempts.push(attempt);
      return Promise.resolve();
    },
  };

  /** The tenant filter, as in the real adapter: another organization's template is not found. */
  private findByKey(organizationId: string, key: string): Notification | undefined {
    return [...this.notifications.values()].find(
      (stored) => stored.organizationId === organizationId && stored.idempotency?.key === key,
    );
  }

  private ownTemplate(organizationId: string, id: TemplateId): Template | undefined {
    const template = this.templates.get(id);
    return template?.organizationId === organizationId ? template : undefined;
  }
}

/** The channel enum's declared order, which is how Postgres sorts it. */
const CHANNEL_ORDER: readonly string[] = Object.values(Channel);

/** The organization is part of the key, as in the real unique index: tenants never collide. */
function endUserKey(organizationId: string, externalId: string): string {
  return `${organizationId} ${externalId}`;
}
