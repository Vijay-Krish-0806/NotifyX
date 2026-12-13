/**
 * Public surface of @notifyx/core: the domain (entities, the delivery state machine, use cases
 * and the ports they need). Apps and adapters import from here only, never from inner files.
 *
 * Core depends on nothing outside itself, not even Node.js. Adapters in
 * @notifyx/infrastructure depend on core, never the other way round: that direction is the
 * dependency rule, enforced in eslint.config.js and by tsconfig rootDir and `types: []`.
 */
export { type Member, type Organization } from './account/account.js';
export { EmailAlreadyRegisteredError } from './account/account-errors.js';
export { type EmailAddress, normalizeEmail } from './account/email-address.js';
export { type OwnedRefreshToken, type RefreshToken } from './account/refresh-token.js';
export { type ApiKey } from './api-key/api-key.js';
export { Channel } from './delivery/channel.js';
export { type AttemptOutcome, type DeliveryAttempt } from './delivery/delivery-attempt.js';
export {
  Delivery,
  type DeliveryEvent,
  type DeliverySnapshot,
  type NewDelivery,
  type StatusChange,
} from './delivery/delivery.js';
export {
  DeliveryConcurrentUpdateError,
  InvalidDeliveryTransitionError,
} from './delivery/delivery-errors.js';
export { assertTransition, DeliveryStatus } from './delivery/delivery-status.js';
export { type EndUser } from './end-user/end-user.js';
export { EndUserHasNotificationsError } from './end-user/end-user-errors.js';
export { DomainError } from './errors/domain-error.js';
export { type IdempotencyRecord, type Notification } from './notification/notification.js';
export {
  IdempotencyKeyReusedError,
  NoTemplatesForEventError,
  UnknownRecipientError,
} from './notification/notification-errors.js';
export {
  type DeliveryOutcome,
  SendNotification,
  type SendNotificationCommand,
  type SendNotificationDependencies,
  type SendNotificationResult,
} from './notification/send-notification.js';
export {
  type MemberRepository,
  type OrganizationRepository,
} from './ports/account-repositories.js';
export { type ApiKeyRepository, type ApiKeyRevocation } from './ports/api-key-repository.js';
export { type Clock } from './ports/clock.js';
export { type DeliveryAttemptRepository } from './ports/delivery-attempt-repository.js';
export { type DeliveryRepository } from './ports/delivery-repository.js';
export {
  type EndUserRemoval,
  type EndUserRepository,
  type EndUserUpsert,
} from './ports/end-user-repository.js';
export { type IdGenerator } from './ports/id-generator.js';
export {
  type NotificationProvider,
  type OutboundMessage,
  type SendFailure,
  type SendResult,
  type SendSuccess,
} from './ports/notification-provider.js';
export {
  type NotificationAddResult,
  type NotificationRepository,
} from './ports/notification-repository.js';
export { type PasswordHasher } from './ports/password-hasher.js';
export {
  type ProviderResolution,
  ProviderResolutionCode,
  type ProviderResolver,
} from './ports/provider-resolver.js';
export { type RefreshTokenRepository } from './ports/refresh-token-repository.js';
export {
  type RenderedText,
  type RenderOptions,
  type TemplateFormat,
  type TemplateRenderer,
} from './ports/template-renderer.js';
export { type TemplateRemoval, type TemplateRepository } from './ports/template-repository.js';
export { type TransactionalRepositories, type UnitOfWork } from './ports/unit-of-work.js';
export {
  type ApiKeyId,
  type DeliveryAttemptId,
  type DeliveryEventId,
  type DeliveryId,
  type EndUserId,
  type MemberId,
  type NotificationId,
  type OrganizationId,
  type RefreshTokenFamilyId,
  type RefreshTokenId,
  type TemplateId,
  type TemplateVersionId,
  toApiKeyId,
  toDeliveryAttemptId,
  toDeliveryEventId,
  toDeliveryId,
  toEndUserId,
  toMemberId,
  toNotificationId,
  toOrganizationId,
  toRefreshTokenFamilyId,
  toRefreshTokenId,
  toTemplateId,
  toTemplateVersionId,
} from './shared/ids.js';
export { type JsonObject, type JsonValue } from './shared/json.js';
export {
  MAX_RENDERED_BODY_LENGTH,
  MAX_RENDERED_SUBJECT_LENGTH,
  type RenderedMessage,
  renderMessage,
} from './template/render.js';
export {
  assertValidContent,
  newTemplate,
  type NewTemplateInput,
  reviseTemplate,
  type Template,
  type TemplateContent,
  type TemplateRevision,
  type TemplateVersion,
  type TemplateWithVersion,
} from './template/template.js';
export {
  TemplateAlreadyExistsError,
  TemplateInUseError,
  TemplateSubjectNotAllowedError,
  TemplateOutputTooLargeError,
  TemplateSubjectRequiredError,
  TemplateSyntaxError,
  TemplateVersionConflictError,
} from './template/template-errors.js';
export { type Actor, type TenantContext } from './tenant/tenant-context.js';
