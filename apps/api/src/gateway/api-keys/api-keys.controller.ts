/**
 * The dashboard's API keys page: POST, GET and DELETE /console/api-keys.
 *
 * @SessionAuth(): only a signed-in member manages keys. An API key cannot create more API
 * keys: a leaked key must not be able to mint replacements that survive its revocation.
 *
 * No Origin check here (unlike /console/auth): these routes authenticate with the Bearer
 * header, which the browser never attaches on its own, so another site cannot forge a request
 * that carries it. CSRF needs an automatically attached credential such as a cookie.
 */
import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post } from '@nestjs/common';
import type { ApiKey, TenantContext } from '@notifyx/core';
import { HttpProblem } from '../../http/problem.js';
import { validateBody } from '../../http/validate-body.js';
import { SessionAuth } from '../auth-strategy.js';
import { Tenant } from '../tenant.decorator.js';
import { ApiKeysService } from './api-keys.service.js';
import { apiKeyIdSchema, createApiKeyBodySchema } from './api-keys.schemas.js';

const NOT_FOUND = 404;

/** A key as the dashboard sees it: never the hash, never the key. */
export interface ApiKeyView {
  readonly id: string;
  readonly name: string;
  readonly keyPrefix: string;
  readonly createdAt: string;
  // null rather than absent, so the dashboard can rely on the field being there.
  readonly lastUsedAt: string | null;
  readonly revokedAt: string | null;
}

export interface CreatedApiKeyResponse extends ApiKeyView {
  /** The full key. Present only in the create response: it cannot be shown again. */
  readonly key: string;
}

@SessionAuth()
@Controller('console/api-keys')
export class ApiKeysController {
  constructor(private readonly apiKeys: ApiKeysService) {}

  @Post()
  @HttpCode(201)
  // The response holds a live credential: no browser cache or proxy may keep a copy.
  @Header('Cache-Control', 'no-store')
  async create(
    @Tenant() tenant: TenantContext,
    @Body() body: unknown,
  ): Promise<CreatedApiKeyResponse> {
    const { name } = validateBody(createApiKeyBodySchema, body);
    const { apiKey, key } = await this.apiKeys.create(tenant, name);
    return { ...toView(apiKey), key };
  }

  @Get()
  async list(@Tenant() tenant: TenantContext): Promise<{ readonly items: ApiKeyView[] }> {
    const keys = await this.apiKeys.list(tenant);
    return { items: keys.map(toView) };
  }

  /**
   * Revokes the key: every request with it fails from now on. 204 also for a key already
   * revoked (the member's goal, "this key must not work", is met). 404 for an ID this tenant
   * does not have, including another tenant's key: answering 403 there would confirm that the
   * ID exists somewhere.
   */
  @Delete(':id')
  @HttpCode(204)
  async revoke(@Tenant() tenant: TenantContext, @Param('id') id: string): Promise<void> {
    const outcome = apiKeyIdSchema.safeParse(id).success
      ? await this.apiKeys.revoke(tenant, id)
      : 'notFound';
    if (outcome === 'notFound') {
      throw new HttpProblem(NOT_FOUND, 'api_key.not_found', 'API key not found');
    }
  }
}

function toView(apiKey: ApiKey): ApiKeyView {
  return {
    id: apiKey.id,
    name: apiKey.name,
    keyPrefix: apiKey.keyPrefix,
    createdAt: apiKey.createdAt.toISOString(),
    lastUsedAt: apiKey.lastUsedAt?.toISOString() ?? null,
    revokedAt: apiKey.revokedAt?.toISOString() ?? null,
  };
}
