/**
 * GET /v1/me: "which organization and key is this?", for a customer's server.
 *
 * The first /v1/* route, and deliberately tiny. A developer who just created a key runs
 *   curl -H "Authorization: Bearer nx_live_…" https://…/v1/me
 * and sees at once whether the key works, before writing any integration code (Stripe and
 * GitHub offer the same kind of endpoint). It also shows the shape every /v1/* route will have
 * from M4: @ApiKeyAuth() on the class, the tenant from @Tenant(), never from the request.
 */
import { Controller, Get } from '@nestjs/common';
import type { ApiKeyId, OrganizationId, TenantContext } from '@notifyx/core';
import { ApiKeyAuth } from '../gateway/auth-strategy.js';
import { Tenant } from '../gateway/tenant.decorator.js';

export interface ApiKeyIdentityResponse {
  readonly organizationId: OrganizationId;
  readonly apiKeyId: ApiKeyId;
}

@ApiKeyAuth()
@Controller('v1/me')
export class ApiKeyIdentityController {
  @Get()
  me(@Tenant() tenant: TenantContext): ApiKeyIdentityResponse {
    // An API-key route always gets an API-key actor. Anything else means the gateway is
    // miswired: fail loudly (500) rather than answer for the wrong caller.
    if (tenant.actor.kind !== 'apiKey') {
      throw new Error(`/v1/me reached with a ${tenant.actor.kind} actor`);
    }
    return { organizationId: tenant.organizationId, apiKeyId: tenant.actor.apiKeyId };
  }
}
