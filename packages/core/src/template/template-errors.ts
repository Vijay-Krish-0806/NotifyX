import { DomainError } from '../errors/domain-error.js';
import type { TemplateId } from '../shared/ids.js';

/** The organization already has a template for this event on this channel. */
export class TemplateAlreadyExistsError extends DomainError {
  override readonly code = 'template.already_exists';

  constructor() {
    super('A template for this event and channel already exists');
  }
}

/**
 * An edit started from a version that is no longer the current one: someone else saved first.
 * Same idea as DeliveryConcurrentUpdateError. The editor should reload, look at what changed,
 * and save again on top of it; retrying blindly would overwrite the other person's work.
 */
export class TemplateVersionConflictError extends DomainError {
  override readonly code = 'template.version_conflict';

  constructor(
    readonly templateId: TemplateId,
    readonly baseVersion: number,
  ) {
    super(
      `Template ${templateId} is no longer at version ${String(baseVersion)}; reload it and try again`,
    );
  }
}

/**
 * The template cannot be deleted: deliveries were rendered with one of its versions, and those
 * records point at it. Same reasoning as EndUserHasNotificationsError: the delivery history must
 * keep saying exactly what was sent.
 */
export class TemplateInUseError extends DomainError {
  override readonly code = 'template.in_use';

  constructor() {
    super('This template has been used for deliveries and cannot be deleted');
  }
}

export class TemplateSubjectRequiredError extends DomainError {
  override readonly code = 'template.subject_required';

  constructor() {
    super('An email template needs a subject');
  }
}

export class TemplateSubjectNotAllowedError extends DomainError {
  override readonly code = 'template.subject_not_allowed';

  constructor() {
    super('An SMS template cannot have a subject');
  }
}
