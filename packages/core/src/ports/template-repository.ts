/**
 * Port: store and read an organization's templates and their versions.
 *
 * Every method takes the organization as an argument (or inside the entity, which the caller
 * built from the TenantContext), and the adapter puts it in every WHERE clause. A template ID
 * from another tenant finds nothing.
 */
import type { OrganizationId, TemplateId } from '../shared/ids.js';
import type { Template, TemplateVersion, TemplateWithVersion } from '../template/template.js';

export type TemplateRemoval = 'deleted' | 'notFound';

export interface TemplateRepository {
  /**
   * Stores a new template with its version 1 (from newTemplate).
   *
   * @throws TemplateAlreadyExistsError if the organization has a template for this key and
   *   channel. Detected by the unique key, so two parallel creates cannot both succeed.
   */
  add(template: Template, version: TemplateVersion): Promise<void>;

  /**
   * Stores `version` (from reviseTemplate) and makes it the template's current version, but
   * only if the current version is still `version.version - 1`, the one the edit started from.
   *
   * @throws TemplateVersionConflictError if it is not: another save got there first, or the
   *   template was deleted in the meantime.
   */
  addVersion(version: TemplateVersion): Promise<void>;

  findById(organizationId: OrganizationId, id: TemplateId): Promise<Template | undefined>;

  /**
   * The organization's templates for one event (key), each with its CURRENT version, ordered by
   * channel. At most one per channel (unique key + channel). Empty if the event has none.
   * Used by a send: the version read here is the one the delivery records and renders.
   */
  findCurrentForEvent(organizationId: OrganizationId, key: string): Promise<TemplateWithVersion[]>;

  /** All of the organization's templates, by key, then channel. */
  list(organizationId: OrganizationId): Promise<Template[]>;

  findVersion(
    organizationId: OrganizationId,
    templateId: TemplateId,
    version: number,
  ): Promise<TemplateVersion | undefined>;

  /** The template's versions, newest first. Empty if the organization has no such template. */
  listVersions(organizationId: OrganizationId, templateId: TemplateId): Promise<TemplateVersion[]>;

  /**
   * Deletes the template and all its versions, in one statement.
   *
   * @throws TemplateInUseError if any version was used by a delivery.
   */
  remove(organizationId: OrganizationId, id: TemplateId): Promise<TemplateRemoval>;
}
