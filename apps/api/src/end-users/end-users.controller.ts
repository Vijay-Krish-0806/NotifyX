/**
 * The public end-user API: PUT, GET and DELETE /v1/end-users/{externalId}.
 *
 * A customer's backend tells NotifyX who its users are and how to reach them, under the
 * customer's OWN user ID, so it never has to store one of ours:
 *
 *   curl -X PUT https://…/v1/end-users/user-42 -H "Authorization: Bearer nx_live_…" \
 *        -H "Content-Type: application/json" -d '{"email":"ravi@acme.example","locale":"en-IN"}'
 *
 * PUT is an upsert: 201 Created the first time, 200 OK after that, same body both times. Sending
 * it again is harmless (idempotent), so a sync job can retry or re-send everything nightly.
 *
 * Our own UUID never appears in a request or a response (toView below). If it did, customers
 * would start storing it, and we could never change how we key end users.
 */
import { Body, Controller, Delete, Get, HttpCode, Param, Put, Res } from '@nestjs/common';
import { endUserExternalIdSchema, putEndUserBodySchema } from '@notifyx/contracts';
import type { EndUser, TenantContext } from '@notifyx/core';
import type { Response } from 'express';
import { ApiKeyAuth } from '../gateway/auth-strategy.js';
import { Tenant } from '../gateway/tenant.decorator.js';
import { HttpProblem } from '../http/problem.js';
import { validateBody } from '../http/validate-body.js';
import { EndUsersService } from './end-users.service.js';

const BAD_REQUEST = 400;
const CREATED = 201;
const NOT_FOUND = 404;

/** An end user as the public API shows it: the customer's ID, never ours. */
export interface EndUserView {
  readonly externalId: string;
  // null rather than absent: the customer sees exactly what PUT stored, every field present.
  readonly email: string | null;
  readonly phone: string | null;
  readonly locale: string | null;
  readonly timezone: string | null;
  readonly createdAt: string;
}

@ApiKeyAuth()
@Controller('v1/end-users')
export class EndUsersController {
  constructor(private readonly endUsers: EndUsersService) {}

  /**
   * passthrough: true lets this handler set the status (201 or 200, known only after the
   * upsert) and the Location header, while Nest still serializes the returned object. Without
   * passthrough, taking @Res() means Nest sends nothing and the handler must send the body
   * itself. Checked in Nest 12.6.3: the default status is set BEFORE the handler runs and not
   * set again after, so the 201 survives.
   */
  @Put(':externalId')
  async put(
    @Tenant() tenant: TenantContext,
    @Param('externalId') externalId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ): Promise<EndUserView> {
    // 400, not 404: the customer is trying to CREATE this ID, so tell them why it is refused.
    const id = endUserExternalIdSchema.safeParse(externalId);
    if (!id.success) {
      throw new HttpProblem(
        BAD_REQUEST,
        'end_user.invalid_external_id',
        id.error.issues[0]?.message ?? 'Invalid external ID',
      );
    }
    const fields = validateBody(putEndUserBodySchema, body);

    const { outcome, endUser } = await this.endUsers.put(tenant, id.data, fields);
    if (outcome === 'created') {
      // Where the new resource lives (RFC 9110, 201 Created). The ID's characters are all
      // URL-safe already; encoding anyway costs nothing and stays correct if the pattern grows.
      response.status(CREATED).location(`/v1/end-users/${encodeURIComponent(id.data)}`);
    }
    return toView(endUser);
  }

  @Get(':externalId')
  async get(
    @Tenant() tenant: TenantContext,
    @Param('externalId') externalId: string,
  ): Promise<EndUserView> {
    // An ID that fails the pattern can never have been stored: answer as for any unknown ID,
    // without a query.
    const endUser = endUserExternalIdSchema.safeParse(externalId).success
      ? await this.endUsers.find(tenant, externalId)
      : undefined;
    if (endUser === undefined) throw endUserNotFound();
    return toView(endUser);
  }

  /**
   * 204 when deleted. 404 for an unknown ID, including another tenant's: 403 would confirm the
   * ID exists somewhere. 409 end_user.has_notifications (from core, mapped in
   * domain-error-statuses.ts) while notifications point at the person: their history is kept.
   */
  @Delete(':externalId')
  @HttpCode(204)
  async remove(
    @Tenant() tenant: TenantContext,
    @Param('externalId') externalId: string,
  ): Promise<void> {
    const outcome = endUserExternalIdSchema.safeParse(externalId).success
      ? await this.endUsers.remove(tenant, externalId)
      : 'notFound';
    if (outcome === 'notFound') throw endUserNotFound();
  }
}

function endUserNotFound(): HttpProblem {
  return new HttpProblem(NOT_FOUND, 'end_user.not_found', 'End user not found');
}

function toView(endUser: EndUser): EndUserView {
  return {
    externalId: endUser.externalId,
    email: endUser.email,
    phone: endUser.phone,
    locale: endUser.locale,
    timezone: endUser.timezone,
    createdAt: endUser.createdAt.toISOString(),
  };
}
