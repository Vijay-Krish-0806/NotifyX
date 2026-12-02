/**
 * @Tenant(): gives a controller method the TenantContext the guard verified.
 *
 *     @SessionAuth()
 *     @Get('api-keys')
 *     list(@Tenant() tenant: TenantContext) { return this.apiKeys.list(tenant); }
 *
 * This is the only way a controller gets an organization ID. There is no decorator that reads
 * one from the body or the URL, so hard rule 4 (the tenant comes from the authenticated
 * context) is the easy path, not a rule to remember.
 */
import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { TenantContext } from '@notifyx/core';
import type { Request } from 'express';
import { tenantOf } from './request-tenant.js';

export const Tenant = createParamDecorator(
  (_data: unknown, context: ExecutionContext): TenantContext => {
    const tenant = tenantOf(context.switchToHttp().getRequest<Request>());
    if (tenant === undefined) {
      // Only reachable if @Tenant() is used on a @Public() route: a bug in our code, so a 500
      // with a clear log line, never a handler running with a made-up or empty tenant.
      throw new Error('@Tenant() used on a route that has no authenticated tenant');
    }
    return tenant;
  },
);
