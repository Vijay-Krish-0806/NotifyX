/**
 * Branded ID types: every ID is a plain string at runtime, but the compiler treats an
 * OrganizationId and an EndUserId as different types.
 *
 * Why it matters here: in a multi-tenant system the most expensive bug is passing the wrong ID
 * into the wrong slot, for example `findById(endUserId, organizationId)` with the arguments
 * swapped. With plain strings that compiles and leaks another tenant's data or finds nothing.
 * With brands it is a compile error.
 *
 * A brand is added only at the trust boundaries: an ID the IdGenerator just created, a row read
 * from the database, or a value the gateway took from the authenticated context. The `to...`
 * functions below are those doors; everything inside passes the branded type along.
 */
declare const brand: unique symbol;

/** A string the compiler tags with `Name`. The tag exists only in types; nothing is stored. */
type Id<Name extends string> = string & { readonly [brand]: Name };

export type OrganizationId = Id<'Organization'>;
export type EndUserId = Id<'EndUser'>;
export type NotificationId = Id<'Notification'>;
export type DeliveryId = Id<'Delivery'>;
export type DeliveryEventId = Id<'DeliveryEvent'>;
export type DeliveryAttemptId = Id<'DeliveryAttempt'>;
export type TemplateId = Id<'Template'>;
export type TemplateVersionId = Id<'TemplateVersion'>;
export type MemberId = Id<'Member'>;
export type ApiKeyId = Id<'ApiKey'>;
export type RefreshTokenId = Id<'RefreshToken'>;
/** All refresh tokens descended from one login share a family (see account/refresh-token.ts). */
export type RefreshTokenFamilyId = Id<'RefreshTokenFamily'>;

export function toOrganizationId(value: string): OrganizationId {
  return value as OrganizationId;
}

export function toEndUserId(value: string): EndUserId {
  return value as EndUserId;
}

export function toNotificationId(value: string): NotificationId {
  return value as NotificationId;
}

export function toDeliveryId(value: string): DeliveryId {
  return value as DeliveryId;
}

export function toDeliveryEventId(value: string): DeliveryEventId {
  return value as DeliveryEventId;
}

export function toDeliveryAttemptId(value: string): DeliveryAttemptId {
  return value as DeliveryAttemptId;
}

export function toTemplateId(value: string): TemplateId {
  return value as TemplateId;
}

export function toTemplateVersionId(value: string): TemplateVersionId {
  return value as TemplateVersionId;
}

export function toMemberId(value: string): MemberId {
  return value as MemberId;
}

export function toApiKeyId(value: string): ApiKeyId {
  return value as ApiKeyId;
}

export function toRefreshTokenId(value: string): RefreshTokenId {
  return value as RefreshTokenId;
}

export function toRefreshTokenFamilyId(value: string): RefreshTokenFamilyId {
  return value as RefreshTokenFamilyId;
}
