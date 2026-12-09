/**
 * Create, read, edit and delete an organization's templates for the dashboard.
 *
 * A thin APPLICATION SERVICE, like EndUsersService: it adds what only the server may decide (our
 * ids, the time), calls core for the rules (newTemplate, reviseTemplate) and the repository for
 * storage, inside one Unit of Work. The rules themselves (version numbering, which channels take
 * a subject, "your edit is out of date") are in core, so this file holds none.
 *
 * Every method uses the organizationId of the TenantContext the gateway verified. A template id
 * from another tenant finds nothing, and the caller answers 404 (hard rule 4).
 */
import { Inject, Injectable } from '@nestjs/common';
import type {
  CreateTemplateBody,
  CreateTemplateVersionBody,
  PreviewTemplateBody,
} from '@notifyx/contracts';
import {
  type Clock,
  type IdGenerator,
  newTemplate,
  type RenderedMessage,
  renderMessage,
  reviseTemplate,
  type Template,
  type TemplateId,
  type TemplateRemoval,
  type TemplateRenderer,
  type TemplateVersion,
  type TemplateWithVersion,
  type TenantContext,
  toTemplateId,
  toTemplateVersionId,
  type UnitOfWork,
} from '@notifyx/core';
import { CLOCK, ID_GENERATOR, TEMPLATE_RENDERER, UNIT_OF_WORK } from '@notifyx/infrastructure';

@Injectable()
export class TemplatesService {
  constructor(
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(TEMPLATE_RENDERER) private readonly renderer: TemplateRenderer,
  ) {}

  /**
   * @throws TemplateAlreadyExistsError (409) if the organization has one for this key + channel.
   * @throws TemplateSubjectRequiredError / TemplateSubjectNotAllowedError, TemplateSyntaxError (400).
   */
  async create(tenant: TenantContext, fields: CreateTemplateBody): Promise<TemplateWithVersion> {
    // Built BEFORE the transaction: newTemplate only checks rules and needs no database, so a
    // broken rule costs no connection.
    const created = newTemplate(
      {
        id: toTemplateId(this.ids.newId()),
        versionId: toTemplateVersionId(this.ids.newId()),
        organizationId: tenant.organizationId,
        key: fields.key,
        channel: fields.channel,
        category: fields.category,
        content: { subject: fields.subject, body: fields.body },
        at: this.clock.now(),
      },
      this.renderer,
    );
    await this.unitOfWork.run(({ templates }) => templates.add(created.template, created.version));
    return created;
  }

  list(tenant: TenantContext): Promise<Template[]> {
    return this.unitOfWork.run(({ templates }) => templates.list(tenant.organizationId));
  }

  /** The template with its current version, or undefined if this tenant has no such template. */
  find(tenant: TenantContext, id: TemplateId): Promise<TemplateWithVersion | undefined> {
    return this.unitOfWork.run(async ({ templates }) => {
      const template = await templates.findById(tenant.organizationId, id);
      if (template === undefined) return undefined;
      // Two reads, but always a matching pair: versions never change, so version N read now is
      // the one the template pointed at, even if someone saves N+1 between the two queries.
      const version = await templates.findVersion(
        tenant.organizationId,
        id,
        template.currentVersion,
      );
      // Only if the template was deleted between the two reads: answer as if it never existed.
      return version === undefined ? undefined : { template, version };
    });
  }

  /**
   * Saves an edit as the next version, which goes live at once. Undefined if this tenant has no
   * such template.
   *
   * @throws TemplateVersionConflictError (409) if `baseVersion` is no longer the current one:
   *   from reviseTemplate when an older save is already visible, from the repository's
   *   conditional UPDATE when two saves race (or the template is deleted) mid-way.
   */
  revise(
    tenant: TenantContext,
    id: TemplateId,
    fields: CreateTemplateVersionBody,
  ): Promise<TemplateWithVersion | undefined> {
    return this.unitOfWork.run(async ({ templates }) => {
      const template = await templates.findById(tenant.organizationId, id);
      if (template === undefined) return undefined;
      const revised = reviseTemplate(
        template,
        {
          baseVersion: fields.baseVersion,
          versionId: toTemplateVersionId(this.ids.newId()),
          content: { subject: fields.subject, body: fields.body },
          at: this.clock.now(),
        },
        this.renderer,
      );
      await templates.addVersion(revised.version);
      return revised;
    });
  }

  /**
   * All versions, newest first. Undefined if this tenant has no such template: a template always
   * has version 1, so an empty list can only mean "not found".
   */
  async versions(tenant: TenantContext, id: TemplateId): Promise<TemplateVersion[] | undefined> {
    const versions = await this.unitOfWork.run(({ templates }) =>
      templates.listVersions(tenant.organizationId, id),
    );
    return versions.length === 0 ? undefined : versions;
  }

  findVersion(
    tenant: TenantContext,
    id: TemplateId,
    version: number,
  ): Promise<TemplateVersion | undefined> {
    return this.unitOfWork.run(({ templates }) =>
      templates.findVersion(tenant.organizationId, id, version),
    );
  }

  /**
   * Renders text that is not saved, with sample data. Reads and writes nothing, so it needs no
   * tenant and no Unit of Work: the result depends only on the request.
   *
   * @throws the same content errors as create (400), TemplateOutputTooLargeError (400).
   */
  preview(fields: PreviewTemplateBody): RenderedMessage {
    return renderMessage(
      this.renderer,
      fields.channel,
      { subject: fields.subject, body: fields.body },
      fields.payload,
    );
  }

  /** @throws TemplateInUseError (409) if a delivery was rendered with one of its versions. */
  remove(tenant: TenantContext, id: TemplateId): Promise<TemplateRemoval> {
    return this.unitOfWork.run(({ templates }) => templates.remove(tenant.organizationId, id));
  }
}
