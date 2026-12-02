/**
 * Hands the TenantContext from the guard (which verified it) to the @Tenant() decorator (which
 * gives it to the controller), for one request.
 *
 * Why a WeakMap keyed by the request object, and not `request.tenant = ...`?
 * - Express's Request type has no `tenant` field. Adding one means a global type augmentation
 *   that claims every request has a tenant, even on public routes where none exists.
 * - Only this file can write the map, so nothing but the guard can set a tenant. Any code can
 *   write a property on the request object, including a body parser by accident.
 * - "Weak" means the entry disappears with the request: no cleanup, no leak.
 *
 * It is not request-wide storage like AsyncLocalStorage: nothing reads it except @Tenant(),
 * and from there the context is passed along as a plain argument.
 */
import type { TenantContext } from '@notifyx/core';
import type { Request } from 'express';

const tenantByRequest = new WeakMap<Request, TenantContext>();

export function attachTenant(request: Request, tenant: TenantContext): void {
  tenantByRequest.set(request, tenant);
}

export function tenantOf(request: Request): TenantContext | undefined {
  return tenantByRequest.get(request);
}
