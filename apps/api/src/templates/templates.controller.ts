/**
 * The dashboard's templates page: /console/templates.
 *
 *   POST   /console/templates                       create (version 1)               201
 *   POST   /console/templates/preview               render unsaved text              200
 *   GET    /console/templates                       list, without text               200
 *   GET    /console/templates/:id                   one, with its current text       200
 *   POST   /console/templates/:id/versions          save an edit as version N+1      201
 *   GET    /console/templates/:id/versions          history, newest first            200
 *   GET    /console/templates/:id/versions/:version one old version                  200
 *   DELETE /console/templates/:id                   delete with all versions         204
 *
 * Why saving is POST …/versions and not PUT …/:id: PUT means "replace this resource", but nothing
 * is replaced. A new, immutable version is APPENDED and the old one stays, readable forever. The
 * URL says what really happens.
 *
 * @SessionAuth(): templates are written by people in the dashboard. API keys (/v1) send
 * notifications that USE templates (step 4); they cannot change them.
 *
 * Errors from core arrive as domain errors and become problems in domain-error-statuses.ts:
 * template.already_exists 409, template.version_conflict 409, template.in_use 409,
 * template.subject_required 400, template.subject_not_allowed 400, template.invalid_syntax 400,
 * template.output_too_large 400.
 */
import { Body, Controller, Delete, Get, HttpCode, Param, Post, Res } from '@nestjs/common';
import {
  createTemplateBodySchema,
  createTemplateVersionBodySchema,
  previewTemplateBodySchema,
} from '@notifyx/contracts';
import {
  type Template,
  type TemplateId,
  type TemplateVersion,
  type TemplateWithVersion,
  type TenantContext,
  toTemplateId,
} from '@notifyx/core';
import type { Response } from 'express';
import { z } from 'zod';
import { SessionAuth } from '../gateway/auth-strategy.js';
import { Tenant } from '../gateway/tenant.decorator.js';
import { HttpProblem } from '../http/problem.js';
import { validateBody } from '../http/validate-body.js';
import { TemplatesService } from './templates.service.js';

const NOT_FOUND = 404;

/**
 * The :id. Checked BEFORE any query: the column is a Postgres uuid, and a malformed value would
 * make the query itself fail (a 500) instead of finding nothing.
 */
const templateIdSchema = z.uuid();

/**
 * The :version: digits only, no leading zero, at most 9 of them (fits a Postgres int). Not
 * Number(): it accepts "1e0", " 1" and "0x1", so five spellings would name one version.
 */
const VERSION_PATTERN = /^[1-9]\d{0,8}$/;

/** A template in the list: no text, which can be 100 000 characters per template. */
export interface TemplateView {
  readonly id: string;
  readonly key: string;
  readonly channel: string;
  readonly category: string | null;
  readonly currentVersion: number;
  readonly createdAt: string;
}

/** One version's text. */
export interface TemplateVersionView {
  readonly version: number;
  readonly subject: string | null;
  readonly body: string;
  readonly createdAt: string;
}

/**
 * A template with its current text: what the editor opens. `currentVersion` is the baseVersion
 * the editor sends back when saving. `updatedAt` is when that version was saved, i.e. the last
 * edit.
 */
export interface TemplateDetailView extends TemplateView {
  readonly subject: string | null;
  readonly body: string;
  readonly updatedAt: string;
}

/** The rendered text, as the person would receive it. */
export interface PreviewView {
  readonly subject: string | null;
  readonly body: string;
  readonly missingVariables: string[];
}

@SessionAuth()
@Controller('console/templates')
export class TemplatesController {
  constructor(private readonly templates: TemplatesService) {}

  /**
   * passthrough: true so the handler can set Location while Nest still serializes the returned
   * object (see EndUsersController.put for the detail).
   */
  @Post()
  @HttpCode(201)
  async create(
    @Tenant() tenant: TenantContext,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ): Promise<TemplateDetailView> {
    const fields = validateBody(createTemplateBodySchema, body);
    const created = await this.templates.create(tenant, fields);
    response.location(`/console/templates/${created.template.id}`);
    return toDetailView(created);
  }

  /**
   * Renders the editor's current, unsaved text with sample data. 200, not 201: nothing is
   * created. A POST rather than a GET because the text and payload travel in a body.
   *
   * `missingVariables` lists the variables the text prints but the payload lacks. Here that is
   * information for the author; a real send will refuse a delivery that has any (step 4).
   *
   * Declared before the ':id' routes for readability only: Express matches method AND path,
   * and no other POST route has a single segment after /console/templates.
   */
  @Post('preview')
  @HttpCode(200)
  preview(@Body() body: unknown): PreviewView {
    const rendered = this.templates.preview(validateBody(previewTemplateBodySchema, body));
    return {
      subject: rendered.subject,
      body: rendered.body,
      missingVariables: [...rendered.missingVariables],
    };
  }

  @Get()
  async list(@Tenant() tenant: TenantContext): Promise<{ readonly items: TemplateView[] }> {
    const templates = await this.templates.list(tenant);
    return { items: templates.map(toView) };
  }

  @Get(':id')
  async get(@Tenant() tenant: TenantContext, @Param('id') id: string): Promise<TemplateDetailView> {
    const found = await this.templates.find(tenant, parseId(id));
    if (found === undefined) throw templateNotFound();
    return toDetailView(found);
  }

  /**
   * 201 with the template as it now is: the editor needs the new currentVersion as the base of
   * its next save. 409 template.version_conflict if `baseVersion` is out of date: the dashboard
   * should reload and show the newer text instead of overwriting it.
   */
  @Post(':id/versions')
  @HttpCode(201)
  async revise(
    @Tenant() tenant: TenantContext,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ): Promise<TemplateDetailView> {
    // The id before the body: for an unknown template, 404 is the more useful answer, whatever
    // the body holds.
    const templateId = parseId(id);
    const fields = validateBody(createTemplateVersionBodySchema, body);
    const revised = await this.templates.revise(tenant, templateId, fields);
    if (revised === undefined) throw templateNotFound();
    response.location(
      `/console/templates/${revised.template.id}/versions/${String(revised.version.version)}`,
    );
    return toDetailView(revised);
  }

  @Get(':id/versions')
  async versions(
    @Tenant() tenant: TenantContext,
    @Param('id') id: string,
  ): Promise<{ readonly items: TemplateVersionView[] }> {
    const versions = await this.templates.versions(tenant, parseId(id));
    if (versions === undefined) throw templateNotFound();
    return { items: versions.map(toVersionView) };
  }

  @Get(':id/versions/:version')
  async version(
    @Tenant() tenant: TenantContext,
    @Param('id') id: string,
    @Param('version') version: string,
  ): Promise<TemplateVersionView> {
    const templateId = parseId(id);
    const found = VERSION_PATTERN.test(version)
      ? await this.templates.findVersion(tenant, templateId, Number(version))
      : undefined;
    if (found === undefined) {
      // One answer for "no such template" and "no such version of it": both mean the URL names
      // nothing this tenant has.
      throw new HttpProblem(NOT_FOUND, 'template_version.not_found', 'Template version not found');
    }
    return toVersionView(found);
  }

  /**
   * 204 when deleted, with all versions. 404 for an unknown id, including another tenant's: 403
   * would confirm the id exists somewhere. 409 template.in_use once a delivery was rendered with
   * it: that history must keep saying exactly what was sent.
   */
  @Delete(':id')
  @HttpCode(204)
  async remove(@Tenant() tenant: TenantContext, @Param('id') id: string): Promise<void> {
    const outcome = await this.templates.remove(tenant, parseId(id));
    if (outcome === 'notFound') throw templateNotFound();
  }
}

/** A malformed id can never have been stored: 404, as for any unknown id, without a query. */
function parseId(id: string): TemplateId {
  if (!templateIdSchema.safeParse(id).success) throw templateNotFound();
  return toTemplateId(id);
}

function templateNotFound(): HttpProblem {
  return new HttpProblem(NOT_FOUND, 'template.not_found', 'Template not found');
}

function toView(template: Template): TemplateView {
  return {
    id: template.id,
    key: template.key,
    channel: template.channel,
    category: template.category,
    currentVersion: template.currentVersion,
    createdAt: template.createdAt.toISOString(),
  };
}

function toVersionView(version: TemplateVersion): TemplateVersionView {
  return {
    version: version.version,
    subject: version.subject,
    body: version.body,
    createdAt: version.createdAt.toISOString(),
  };
}

function toDetailView({ template, version }: TemplateWithVersion): TemplateDetailView {
  return {
    ...toView(template),
    subject: version.subject,
    body: version.body,
    updatedAt: version.createdAt.toISOString(),
  };
}
