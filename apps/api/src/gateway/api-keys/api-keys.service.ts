/**
 * Create, list and revoke an organization's API keys.
 *
 * It lives in the gateway, next to console-auth, because issuing a credential is part of
 * authentication (hard rule 3): the format, the hash and (step 3b) the check all live here, so
 * no other module ever sees how keys are made.
 *
 * Every method takes the TenantContext the guard verified and passes ITS organizationId to the
 * repository. Nothing here reads an organization from the request (hard rule 4).
 */
import { Inject, Injectable } from '@nestjs/common';
import {
  type ApiKey,
  type ApiKeyRevocation,
  type Clock,
  type IdGenerator,
  type TenantContext,
  toApiKeyId,
  type UnitOfWork,
} from '@notifyx/core';
import { CLOCK, ID_GENERATOR, UNIT_OF_WORK } from '@notifyx/infrastructure';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { generateApiKey } from './api-key-format.js';

export interface CreatedApiKey {
  readonly apiKey: ApiKey;
  /** The full key. The only moment it exists outside the customer's hands: return it, forget it. */
  readonly key: string;
}

@Injectable()
export class ApiKeysService {
  constructor(
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
    @InjectPinoLogger(ApiKeysService.name) private readonly logger: PinoLogger,
  ) {}

  async create(tenant: TenantContext, name: string): Promise<CreatedApiKey> {
    const { key, keyPrefix, keyHash } = generateApiKey();
    const apiKey: ApiKey = {
      id: toApiKeyId(this.ids.newId()),
      organizationId: tenant.organizationId,
      name,
      keyPrefix,
      keyHash,
      lastUsedAt: undefined,
      revokedAt: undefined,
      createdAt: this.clock.now(),
    };
    // A prefix collision (about 71 random bits, so practically never) would fail the unique
    // index and surface as a 500; the member simply tries again. Not worth a retry loop.
    await this.unitOfWork.run(({ apiKeys }) => apiKeys.add(apiKey));

    // Who created which key, for audits. The prefix is safe to log; the key never is.
    this.logger.info(
      { apiKeyId: apiKey.id, keyPrefix, organizationId: tenant.organizationId },
      'API key created',
    );
    return { apiKey, key };
  }

  list(tenant: TenantContext): Promise<ApiKey[]> {
    return this.unitOfWork.run(({ apiKeys }) => apiKeys.listByOrganization(tenant.organizationId));
  }

  async revoke(tenant: TenantContext, id: string): Promise<ApiKeyRevocation> {
    const apiKeyId = toApiKeyId(id);
    const now = this.clock.now();
    const outcome = await this.unitOfWork.run(({ apiKeys }) =>
      apiKeys.revoke(tenant.organizationId, apiKeyId, now),
    );
    // Logged only when it really happened, so the log has one entry per key, at the moment the
    // key stopped working.
    if (outcome === 'revoked') {
      this.logger.info({ apiKeyId, organizationId: tenant.organizationId }, 'API key revoked');
    }
    return outcome;
  }
}
