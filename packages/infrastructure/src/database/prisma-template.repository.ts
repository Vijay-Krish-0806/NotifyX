/**
 * TemplateRepository (a core port) implemented with Prisma. Built only by PrismaUnitOfWork, so
 * every method runs inside the caller's transaction.
 *
 * Every query filters by organizationId, including the lookups by template ID: an ID is
 * unguessable, but "unguessable" is not access control. IDs leak into logs, URLs and screenshots.
 */
import {
  type OrganizationId,
  type Template,
  TemplateAlreadyExistsError,
  type TemplateId,
  TemplateInUseError,
  type TemplateRemoval,
  type TemplateRepository,
  type TemplateVersion,
  TemplateVersionConflictError,
  type TemplateWithVersion,
  toOrganizationId,
  toTemplateId,
  toTemplateVersionId,
} from '@notifyx/core';
import type { Prisma } from '../generated/prisma/client.js';
import { isForeignKeyViolationOf, isUniqueViolationOf } from './prisma-errors.js';

type TemplateRow = Prisma.TemplateGetPayload<object>;
type TemplateVersionRow = Prisma.TemplateVersionGetPayload<object>;

// unique (organization_id, key, channel): one template per event and channel in a tenant.
const TEMPLATE_KEY_CHANNEL_UNIQUE = 'templates_organization_id_key_channel_key';
// deliveries -> template_versions, ON DELETE RESTRICT: a used version cannot disappear.
const DELIVERIES_TEMPLATE_VERSION_FOREIGN_KEY =
  'deliveries_organization_id_template_version_id_fkey';

export class PrismaTemplateRepository implements TemplateRepository {
  constructor(private readonly db: Prisma.TransactionClient) {}

  async add(template: Template, version: TemplateVersion): Promise<void> {
    try {
      await this.db.template.create({
        data: {
          id: template.id,
          organizationId: template.organizationId,
          key: template.key,
          channel: template.channel,
          category: template.category,
          currentVersion: template.currentVersion,
          createdAt: template.createdAt,
        },
      });
    } catch (error) {
      // The unique key decides, not a "does it exist?" query first: two parallel creates would
      // both see "no" and both insert. The constraint cannot be raced.
      if (isUniqueViolationOf(error, TEMPLATE_KEY_CHANNEL_UNIQUE)) {
        throw new TemplateAlreadyExistsError();
      }
      throw error;
    }
    await this.db.templateVersion.create({ data: versionRow(version) });
  }

  /**
   * Optimistic concurrency in one statement:
   *
   *   UPDATE templates SET current_version = N+1
   *   WHERE organization_id = $org AND id = $id AND current_version = N
   *
   * If two saves of version N+1 race, Postgres makes the second UPDATE wait on the row lock
   * the first one holds. When the first commits, Postgres re-checks the second's WHERE against
   * the NEW row (READ COMMITTED): current_version is now N+1, the condition fails, 0 rows. So
   * exactly one save wins and the other gets a conflict, never a silent overwrite.
   *
   * The UPDATE goes first, before inserting the version, because it is what takes the lock: the
   * insert then runs knowing this transaction owns version N+1. (The unique key
   * (organization_id, template_id, version) would also stop a duplicate, but only as a 500.)
   */
  async addVersion(version: TemplateVersion): Promise<void> {
    const baseVersion = version.version - 1;
    const { count } = await this.db.template.updateMany({
      where: {
        organizationId: version.organizationId,
        id: version.templateId,
        currentVersion: baseVersion,
      },
      data: { currentVersion: version.version },
    });
    // 0 rows: another save won, or the template was deleted. Both mean "reload".
    if (count === 0) throw new TemplateVersionConflictError(version.templateId, baseVersion);

    await this.db.templateVersion.create({ data: versionRow(version) });
  }

  async findById(organizationId: OrganizationId, id: TemplateId): Promise<Template | undefined> {
    const row = await this.db.template.findUnique({
      where: { organizationId_id: { organizationId, id } },
    });
    return row === null ? undefined : toTemplate(row);
  }

  /**
   * Two indexed queries: the event's templates (unique (organization_id, key, channel)), then
   * exactly their current versions (unique (organization_id, template_id, version)). Prisma
   * cannot filter a relation by another column of the parent row ("version = current_version"),
   * and loading every version only to keep one each would read a template's whole history.
   *
   * Between the two queries another request may save version N+1. That is harmless: version N
   * still exists (versions are immutable) and is what this send uses. A template deleted in
   * between has no version left and is simply skipped.
   */
  async findCurrentForEvent(
    organizationId: OrganizationId,
    key: string,
  ): Promise<TemplateWithVersion[]> {
    const templates = await this.db.template.findMany({
      where: { organizationId, key },
      orderBy: { channel: 'asc' },
    });
    if (templates.length === 0) return [];
    const versions = await this.db.templateVersion.findMany({
      where: {
        organizationId,
        OR: templates.map((row) => ({ templateId: row.id, version: row.currentVersion })),
      },
    });
    const byTemplate = new Map(versions.map((row) => [row.templateId, row]));
    return templates.flatMap((row) => {
      const version = byTemplate.get(row.id);
      return version === undefined
        ? []
        : [{ template: toTemplate(row), version: toTemplateVersion(version) }];
    });
  }

  async list(organizationId: OrganizationId): Promise<Template[]> {
    // Channel sorts in the enum's declared order (email, sms, push, in_app), not alphabetically:
    // Postgres orders enum values by their position, which keeps email first, as people expect.
    const rows = await this.db.template.findMany({
      where: { organizationId },
      orderBy: [{ key: 'asc' }, { channel: 'asc' }],
    });
    return rows.map(toTemplate);
  }

  async findVersion(
    organizationId: OrganizationId,
    templateId: TemplateId,
    version: number,
  ): Promise<TemplateVersion | undefined> {
    const row = await this.db.templateVersion.findUnique({
      where: {
        organizationId_templateId_version: { organizationId, templateId, version },
      },
    });
    return row === null ? undefined : toTemplateVersion(row);
  }

  async listVersions(
    organizationId: OrganizationId,
    templateId: TemplateId,
  ): Promise<TemplateVersion[]> {
    const rows = await this.db.templateVersion.findMany({
      where: { organizationId, templateId },
      orderBy: { version: 'desc' },
    });
    return rows.map(toTemplateVersion);
  }

  /**
   * One DELETE on templates; the versions go with it (ON DELETE CASCADE, migration
   * template_versions_cascade). One statement is what makes it safe: deleting the versions
   * first and the template second would leave a gap in which a concurrent save could add a
   * version, and the second delete would then fail on that new version.
   *
   * If a delivery used any version, the cascade reaches that version and the RESTRICT key from
   * deliveries stops the whole statement: nothing is deleted.
   */
  async remove(organizationId: OrganizationId, id: TemplateId): Promise<TemplateRemoval> {
    try {
      const { count } = await this.db.template.deleteMany({ where: { organizationId, id } });
      return count === 1 ? 'deleted' : 'notFound';
    } catch (error) {
      if (isForeignKeyViolationOf(error, DELIVERIES_TEMPLATE_VERSION_FOREIGN_KEY)) {
        throw new TemplateInUseError();
      }
      throw error;
    }
  }
}

function versionRow(version: TemplateVersion) {
  return {
    id: version.id,
    organizationId: version.organizationId,
    templateId: version.templateId,
    version: version.version,
    subject: version.subject,
    body: version.body,
    createdAt: version.createdAt,
  };
}

/** Channel passes straight across: core's values are the Postgres enum's labels. */
function toTemplate(row: TemplateRow): Template {
  return {
    id: toTemplateId(row.id),
    organizationId: toOrganizationId(row.organizationId),
    key: row.key,
    channel: row.channel,
    category: row.category,
    currentVersion: row.currentVersion,
    createdAt: row.createdAt,
  };
}

function toTemplateVersion(row: TemplateVersionRow): TemplateVersion {
  return {
    id: toTemplateVersionId(row.id),
    organizationId: toOrganizationId(row.organizationId),
    templateId: toTemplateId(row.templateId),
    version: row.version,
    subject: row.subject,
    body: row.body,
    createdAt: row.createdAt,
  };
}
