/**
 * Template: "what to send" for one event on one channel, e.g. Acme's 'order-shipped' email.
 *
 * Its text lives in VERSIONS, which never change once written. Editing a template adds version
 * N+1 and points `currentVersion` at it; version N stays exactly as it was. Why: a delivery
 * records the version it was rendered with (deliveries.template_version_id), so "what did Asha
 * receive last Tuesday?" has a true answer forever. If an edit overwrote the text, the history
 * would silently start describing messages nobody was ever sent.
 *
 * The two functions below are the only way to make a template or a version. They hold the rules
 * (version numbering, which channels take a subject), so the API, the dashboard's future import
 * and any test all obey the same rules without repeating them. Like Delivery.create, they take
 * IDs and the time as input: core cannot generate UUIDs or read the clock.
 */
import { Channel } from '../delivery/channel.js';
import type { OrganizationId, TemplateId, TemplateVersionId } from '../shared/ids.js';
import {
  TemplateSubjectNotAllowedError,
  TemplateSubjectRequiredError,
  TemplateVersionConflictError,
} from './template-errors.js';

export interface Template {
  readonly id: TemplateId;
  readonly organizationId: OrganizationId;
  /** The event it answers to, e.g. 'order-shipped'. Fixed at creation, like the channel. */
  readonly key: string;
  readonly channel: Channel;
  /** Groups templates for preferences (M8), e.g. 'transactional', 'marketing'. */
  readonly category: string | null;
  /** The version new sends use: always the newest one (saving publishes). */
  readonly currentVersion: number;
  readonly createdAt: Date;
}

/** The text of one version. */
export interface TemplateContent {
  /** Email: required. Push and in-app: optional (the title). SMS: none. */
  readonly subject: string | null;
  readonly body: string;
}

export interface TemplateVersion extends TemplateContent {
  readonly id: TemplateVersionId;
  readonly organizationId: OrganizationId;
  readonly templateId: TemplateId;
  /** 1, 2, 3, … per template, with no gaps. */
  readonly version: number;
  readonly createdAt: Date;
}

/** A template together with one of its versions, as created or revised. */
export interface TemplateWithVersion {
  readonly template: Template;
  readonly version: TemplateVersion;
}

export interface NewTemplateInput {
  readonly id: TemplateId;
  readonly versionId: TemplateVersionId;
  readonly organizationId: OrganizationId;
  readonly key: string;
  readonly channel: Channel;
  readonly category: string | null;
  readonly content: TemplateContent;
  readonly at: Date;
}

/** A new template and its version 1. */
export function newTemplate(input: NewTemplateInput): TemplateWithVersion {
  assertSubjectFits(input.channel, input.content.subject);
  const template: Template = {
    id: input.id,
    organizationId: input.organizationId,
    key: input.key,
    channel: input.channel,
    category: input.category,
    currentVersion: 1,
    createdAt: input.at,
  };
  return { template, version: versionOf(template, input.versionId, input.content, input.at) };
}

export interface TemplateRevision {
  /** The version the editor started from. It must still be the current one. */
  readonly baseVersion: number;
  readonly versionId: TemplateVersionId;
  readonly content: TemplateContent;
  readonly at: Date;
}

/**
 * The next version of `template`, which becomes its current one.
 *
 * `baseVersion` is optimistic concurrency control: the editor says which version they were
 * looking at. If someone saved in the meantime, this edit was made against text that is no
 * longer live, and publishing it would silently undo their change ("lost update"). So it is
 * refused, and the editor reloads and decides.
 *
 * This check catches what was already committed when the template was loaded. Two saves racing
 * after that are caught by the repository, which moves current_version only if it still equals
 * baseVersion (one conditional UPDATE): the check here gives a fast, clear answer, the one there
 * is the guarantee.
 */
export function reviseTemplate(
  template: Template,
  revision: TemplateRevision,
): TemplateWithVersion {
  if (revision.baseVersion !== template.currentVersion) {
    throw new TemplateVersionConflictError(template.id, revision.baseVersion);
  }
  assertSubjectFits(template.channel, revision.content.subject);
  const revised: Template = { ...template, currentVersion: template.currentVersion + 1 };
  return {
    template: revised,
    version: versionOf(revised, revision.versionId, revision.content, revision.at),
  };
}

function versionOf(
  template: Template,
  id: TemplateVersionId,
  content: TemplateContent,
  at: Date,
): TemplateVersion {
  return {
    id,
    organizationId: template.organizationId,
    templateId: template.id,
    version: template.currentVersion,
    subject: content.subject,
    body: content.body,
    createdAt: at,
  };
}

/**
 * Email cannot be sent without a subject line; an SMS has nowhere to put one (dropping it
 * silently would surprise the author). Push and in-app may use it as a title, or not.
 */
function assertSubjectFits(channel: Channel, subject: string | null): void {
  if (channel === Channel.EMAIL && subject === null) throw new TemplateSubjectRequiredError();
  if (channel === Channel.SMS && subject !== null) throw new TemplateSubjectNotAllowedError();
}
