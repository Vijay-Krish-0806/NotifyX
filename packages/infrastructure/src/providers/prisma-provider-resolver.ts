/**
 * ProviderResolver (a core port) on provider_configs: reads the tenant's row, decrypts its
 * settings, validates them and builds the adapter, for every send.
 *
 * Why per send and not cached: a tenant who fixes a wrong password expects the next message to
 * use the new one, and an SMTP transport per message is nodemailer's default anyway (see
 * smtp-email-provider.ts). The cost is one indexed query (the unique index on
 * (organization_id, channel, priority) serves it) and one AES-GCM decryption, microseconds.
 * Caching, with its invalidation problem, can wait until a measurement says it matters.
 *
 * Plaintext settings never leave this call: they go from decrypt() straight into the adapter's
 * constructor, and nothing here logs or returns them (plan: "decrypted only in the adapter").
 *
 * Not inside the Unit of Work on purpose: this is a read, and the send that follows it is a
 * network call that must never run while a database transaction is held open.
 */
import {
  type Channel,
  type OrganizationId,
  type ProviderResolution,
  ProviderResolutionCode,
  type ProviderResolver,
} from '@notifyx/core';
import {
  type ProviderConfigCipher,
  ProviderConfigDecryptionError,
} from '../crypto/provider-config-cipher.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import { PROVIDER_TYPES, type ProviderType } from './provider-types.js';

export class PrismaProviderResolver implements ProviderResolver {
  /**
   * @param types the registry; tests pass their own to prove a new type needs no change here.
   */
  constructor(
    private readonly prisma: PrismaClient,
    private readonly cipher: ProviderConfigCipher,
    private readonly types: ReadonlyMap<string, ProviderType> = PROVIDER_TYPES,
  ) {}

  async resolve(organizationId: OrganizationId, channel: Channel): Promise<ProviderResolution> {
    // The tenant filter is the security boundary: organizationId comes from the authenticated
    // context (hard rule 4), so a tenant can only ever be handed its own credentials.
    const row = await this.prisma.providerConfig.findFirst({
      where: { organizationId, channel, enabled: true },
      // Lowest number first: the primary. Failover to the next one by priority is M6.
      orderBy: { priority: 'asc' },
      select: { type: true, configEncrypted: true },
    });
    if (row === null) {
      return permanent(
        ProviderResolutionCode.NO_PROVIDER_CONFIGURED,
        `No enabled ${channel} provider is configured`,
      );
    }

    const type = this.types.get(row.type);
    if (type === undefined) {
      return permanent(
        ProviderResolutionCode.PROVIDER_CONFIG_INVALID,
        `Unknown provider type "${row.type}"`,
      );
    }
    // Possible only through a bad write (the seed today, an endpoint later): an 'smtp' row filed
    // under sms. Caught here, it is a clear config failure; missed, the adapter would throw.
    if (type.channel !== channel) {
      return permanent(
        ProviderResolutionCode.PROVIDER_CONFIG_INVALID,
        `Provider type "${row.type}" delivers ${type.channel}, not ${channel}`,
      );
    }

    let settings;
    try {
      settings = this.cipher.decrypt(row.configEncrypted, {
        organizationId,
        channel,
        type: row.type,
      });
    } catch (error) {
      if (!(error instanceof ProviderConfigDecryptionError)) throw error;
      return decryptionFailure(error);
    }

    const built = type.build(settings);
    if (!built.ok) {
      return permanent(
        ProviderResolutionCode.PROVIDER_CONFIG_INVALID,
        `Settings for "${row.type}" are invalid: ${built.problems.join('; ')}`,
      );
    }
    return { ok: true, provider: built.provider };
  }
}

function permanent(errorCode: string, detail: string): ProviderResolution {
  return { ok: false, retryable: false, errorCode, detail };
}

/**
 * Which decryption failures a fix on OUR side can cure (agreed 2026-12-10):
 * - unknown_key_version, authentication_failed: the key in the environment is missing, wrong or
 *   rotated away; once the deploy is fixed, the same row decrypts. Retryable. (A tampered blob
 *   also fails authentication; GCM cannot tell the two apart, and retries are bounded, so the
 *   cost of treating it as retryable is a few wasted attempts.)
 * - malformed, not_an_object: the stored bytes or settings themselves are wrong; no key change
 *   helps. Permanent.
 */
function decryptionFailure(error: ProviderConfigDecryptionError): ProviderResolution {
  const detail = `Provider settings could not be decrypted: ${error.reason}`;
  switch (error.reason) {
    case 'unknown_key_version':
    case 'authentication_failed':
      return {
        ok: false,
        retryable: true,
        errorCode: ProviderResolutionCode.PROVIDER_CONFIG_UNREADABLE,
        detail,
      };
    case 'malformed':
    case 'not_an_object':
      return permanent(ProviderResolutionCode.PROVIDER_CONFIG_INVALID, detail);
  }
}
