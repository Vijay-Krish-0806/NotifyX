/**
 * GET /console/me: "who am I signed in as?". The dashboard calls it after login and on load.
 *
 * It is the first real @SessionAuth() route, and it shows the shape every feature route will
 * have: this controller never sees the token. The gateway's guard checks the token; @Tenant()
 * hands over the result. The controller can only use the tenant the gateway verified, never one
 * from the request (hard rule 4).
 *
 * The two IDs come from the token; the email and organization name are read from Postgres
 * (AccountService), scoped by this same verified tenant. The dashboard shows them in its sidebar.
 */
import { Controller, Get } from '@nestjs/common';
import type { MemberId, OrganizationId, TenantContext } from '@notifyx/core';
import { SessionAuth } from '../gateway/auth-strategy.js';
import { Tenant } from '../gateway/tenant.decorator.js';
import { AccountService } from './account.service.js';

export interface MeResponse {
  readonly organizationId: OrganizationId;
  readonly memberId: MemberId;
  readonly email: string;
  readonly organizationName: string;
}

@SessionAuth()
@Controller('console/me')
export class MeController {
  constructor(private readonly account: AccountService) {}

  @Get()
  async me(@Tenant() tenant: TenantContext): Promise<MeResponse> {
    // A session always names a member. If an API key's tenant ever reached this route, the
    // gateway would be miswired: fail loudly (500) rather than answer for the wrong actor.
    if (tenant.actor.kind !== 'member') {
      throw new Error(`/console/me reached with a ${tenant.actor.kind} actor`);
    }
    const profile = await this.account.profileOf(tenant);
    return { organizationId: tenant.organizationId, memberId: tenant.actor.memberId, ...profile };
  }
}
