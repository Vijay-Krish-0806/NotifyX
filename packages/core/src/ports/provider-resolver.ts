/**
 * Port: finds the provider that delivers a tenant's messages on one channel.
 *
 * Pattern: this is a FACTORY behind a port. The use case that sends (M4 step 4) asks "who sends
 * Acme's email?" and gets back a ready NotificationProvider; it never learns that the answer came
 * from a database row, that the row's settings were encrypted, or that 'smtp' means nodemailer.
 * So adding a provider type (Twilio, FCM, a test double) is a change in infrastructure only, and
 * SendNotification is not edited (Open/Closed; this is the M4 prove-it).
 *
 * Why the factory needs the TENANT, not only the channel: each tenant sends through its own
 * account (its own SMTP relay, its own SMS sender), configured in provider_configs. A
 * channel-only factory could only ever return one shared provider for everyone.
 *
 * Why a result VALUE again: "this tenant has no SMS provider" or "its settings are broken" are
 * expected outcomes for one delivery, not crashes. They come back in the same SendFailure shape
 * a failed send has, so the use case records every failure the same way (a delivery_attempts
 * row with an error code) instead of handling three kinds of exception.
 */
import type { Channel } from '../delivery/channel.js';
import type { OrganizationId } from '../shared/ids.js';
import type { NotificationProvider, SendFailure } from './notification-provider.js';

export type ProviderResolution =
  | { readonly ok: true; readonly provider: NotificationProvider }
  | ({ readonly ok: false } & Omit<SendFailure, 'ok'>);

/**
 * The error codes a resolution can fail with, beside the provider's own send codes.
 * - no_provider_configured: the tenant has no enabled provider for the channel. Permanent:
 *   there is no platform default to fall back on (agreed 2026-12-09).
 * - provider_config_invalid: the stored settings are wrong for their provider type (a missing
 *   host, an unknown type) or damaged. Permanent: the same row fails the same way every time.
 * - provider_config_unreadable: the settings cannot be decrypted (the key is missing, wrong or
 *   rotated away). RETRYABLE: that is usually a deploy mistake on our side, and once the key is
 *   fixed the same row works again (agreed 2026-12-10).
 */
export const ProviderResolutionCode = {
  NO_PROVIDER_CONFIGURED: 'no_provider_configured',
  PROVIDER_CONFIG_INVALID: 'provider_config_invalid',
  PROVIDER_CONFIG_UNREADABLE: 'provider_config_unreadable',
} as const;

export interface ProviderResolver {
  /**
   * The provider for this tenant and channel. When the tenant has several (failover order,
   * M6), the one with the lowest priority number among the enabled ones.
   *
   * Rejects only when the lookup itself fails (the database is down): that is an outage, not a
   * fact about this delivery.
   */
  resolve(organizationId: OrganizationId, channel: Channel): Promise<ProviderResolution>;
}
