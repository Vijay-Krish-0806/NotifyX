/**
 * POST /v1/notifications: a customer's backend asks NotifyX to notify one of its users.
 *
 *   curl -X POST http://127.0.0.1:3000/v1/notifications -H "Authorization: Bearer nx_live_…" \
 *        -H "Content-Type: application/json" \
 *        -d '{"to":"user-42","event":"order-shipped","payload":{"name":"Asha","orderId":"42"}}'
 *
 * ┌──────────────────────────────────────────────────────────────────────────────────────────┐
 * │ SYNCHRONOUS MVP (M4). The response waits until every channel has been tried, so it says  │
 * │ SENT or FAILED per channel. M5 REPLACES THIS: 202 Accepted with only the notification id, │
 * │ answered before any provider is called (plan 7.2).                                        │
 * └──────────────────────────────────────────────────────────────────────────────────────────┘
 *
 * 201 even when every delivery FAILED: the REQUEST succeeded (a notification now exists, with its
 * history), and what happened on each channel is in the body. A 4xx means "nothing was stored,
 * fix your request": an unknown person or event, or an invalid body.
 *
 * No Location header yet: it would point at GET /v1/notifications/{id}, which arrives in step 6,
 * and a Location that answers 404 is worse than none.
 *
 * Idempotency-Key (optional header, read by the gateway's @Idempotency()): a repeat of the same
 * key and body answers 201 again, with the FIRST notification read back from the database and
 * `Idempotent-Replayed: true`; nothing is stored or sent twice. The same key with a different
 * body is 422 idempotency.key_reused.
 */
import { Body, Controller, Post, Res } from '@nestjs/common';
import { sendNotificationBodySchema } from '@notifyx/contracts';
import {
  type DeliveryOutcome,
  type IdempotencyRecord,
  SendNotification,
  type SendNotificationResult,
  type TenantContext,
} from '@notifyx/core';
import type { Response } from 'express';
import { ApiKeyAuth } from '../gateway/auth-strategy.js';
import { IDEMPOTENT_REPLAYED_HEADER, Idempotency } from '../gateway/idempotency.js';
import { Tenant } from '../gateway/tenant.decorator.js';
import { validateBody } from '../http/validate-body.js';

/** A notification as the public API shows it. */
export interface NotificationView {
  readonly id: string;
  /** The externalId it was sent to, as the caller named them (never our end-user UUID). */
  readonly to: string;
  readonly event: string;
  readonly createdAt: string;
  readonly deliveries: readonly DeliveryView[];
}

export interface DeliveryView {
  readonly id: string;
  readonly channel: string;
  /** SENT or FAILED in M4: the synchronous MVP finishes what it starts. */
  readonly status: string;
  /** The provider type asked ('smtp', 'mock_sms'); null if it failed before one was. */
  readonly provider: string | null;
  /** Why it failed ('missing_contact', 'smtp_550', ...); null when SENT. */
  readonly errorCode: string | null;
}

@ApiKeyAuth()
@Controller('v1/notifications')
export class NotificationsController {
  constructor(private readonly sendNotification: SendNotification) {}

  /**
   * 201 with one entry per channel. 400 request.invalid_body, idempotency.invalid_key,
   * notification.unknown_recipient or notification.no_templates when nothing was stored; 422
   * idempotency.key_reused (domain codes mapped in domain-error-statuses.ts).
   *
   * @Res passthrough: only to add a header on a replay; Nest still sends the returned object.
   */
  @Post()
  async send(
    @Tenant() tenant: TenantContext,
    @Idempotency() idempotency: IdempotencyRecord | null,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ): Promise<NotificationView> {
    const request = validateBody(sendNotificationBodySchema, body);
    const result = await this.sendNotification.execute({
      // From the API key, never from the body (hard rule 4); the schema refuses a body field
      // that tries.
      organizationId: tenant.organizationId,
      to: request.to,
      event: request.event,
      payload: request.payload,
      channels: request.channels,
      idempotency,
    });
    // Same status as the first answer (201): to a client, a replay IS the first answer, which
    // is the point. The header is for clients and logs that want to know it was one.
    if (result.replayed) response.setHeader(IDEMPOTENT_REPLAYED_HEADER, 'true');
    // request.to is safe on a replay too: the fingerprints matched, so it is the same body.
    return toView(result, request.to);
  }
}

/**
 * The payload is not echoed: the caller already has it, and it often holds personal data that
 * would then sit in one more response log.
 */
function toView(
  { notification, deliveries }: SendNotificationResult,
  to: string,
): NotificationView {
  return {
    id: notification.id,
    to,
    event: notification.event,
    createdAt: notification.createdAt.toISOString(),
    deliveries: deliveries.map(toDeliveryView),
  };
}

function toDeliveryView(outcome: DeliveryOutcome): DeliveryView {
  return {
    id: outcome.id,
    channel: outcome.channel,
    status: outcome.status,
    provider: outcome.provider,
    errorCode: outcome.errorCode,
  };
}
