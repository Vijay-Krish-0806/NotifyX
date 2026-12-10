/**
 * Use case SendNotification: "send event X to person Y with these variables".
 *
 * ┌──────────────────────────────────────────────────────────────────────────────────────────┐
 * │ SYNCHRONOUS MVP (M4). M5 REPLACES THIS: the request will only store the notification and │
 * │ an outbox row and answer 202, and a worker will do the sending. Everything after the     │
 * │ first transaction moves to that worker.                                                  │
 * └──────────────────────────────────────────────────────────────────────────────────────────┘
 *
 * Pattern: a USE CASE (application service). It holds the ORDER of the steps and no
 * technology: no SQL, no SMTP, no HTTP. Everything outside comes in through a port (Unit of
 * Work, ProviderResolver, TemplateRenderer, IdGenerator, Clock), so the same class runs on
 * Postgres and Mailpit in the app and on in-memory fakes in its unit tests. And because it only
 * knows the ProviderResolver port, adding a provider never edits this file (Open/Closed).
 *
 * The steps:
 *  1. ONE TRANSACTION: find the end user and the event's templates, store the notification and
 *     one delivery per channel, each moved PENDING -> PROCESSING. All or nothing: a crash here
 *     leaves no half-stored request.
 *  2. Per delivery, OUTSIDE any transaction: pick the address, render, resolve the provider,
 *     send. A send can take seconds (the SMTP socket timeout is 15 s); holding a transaction,
 *     and with it a pooled connection, that long would let one slow mail server drain the
 *     database pool for every tenant.
 *  3. Per delivery, ONE TRANSACTION: the final status with its event, plus the attempt row.
 *
 * Known gap, accepted for the MVP and closed in M5: if the process dies between 2 and 3, the
 * delivery stays PROCESSING and nobody knows whether it went out. The outbox and the worker's
 * retries exist for exactly that.
 */
import { Channel } from '../delivery/channel.js';
import { Delivery } from '../delivery/delivery.js';
import { DeliveryStatus } from '../delivery/delivery-status.js';
import type { EndUser } from '../end-user/end-user.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type { NotificationProvider } from '../ports/notification-provider.js';
import type { ProviderResolver } from '../ports/provider-resolver.js';
import type { TemplateRenderer } from '../ports/template-renderer.js';
import type { UnitOfWork } from '../ports/unit-of-work.js';
import {
  type DeliveryId,
  type OrganizationId,
  toDeliveryAttemptId,
  toDeliveryEventId,
  toDeliveryId,
  toNotificationId,
} from '../shared/ids.js';
import type { JsonObject } from '../shared/json.js';
import { renderMessage } from '../template/render.js';
import type { TemplateContent } from '../template/template.js';
import { TemplateOutputTooLargeError } from '../template/template-errors.js';
import type { Notification } from './notification.js';
import { NoTemplatesForEventError, UnknownRecipientError } from './notification-errors.js';

export interface SendNotificationCommand {
  /** From the authenticated API key, never from the request body (hard rule 4). */
  readonly organizationId: OrganizationId;
  /** The end user's externalId. They must already exist (agreed 2026-12-10). */
  readonly to: string;
  /** The event name, i.e. the template key, e.g. 'order-shipped'. */
  readonly event: string;
  readonly payload: JsonObject;
  /** Only these channels; absent means every channel the event has a template for. */
  readonly channels?: readonly Channel[];
}

/** What happened to one channel, as the caller sees it. */
export interface DeliveryOutcome {
  readonly id: DeliveryId;
  readonly channel: Channel;
  /** SENT or FAILED: the synchronous MVP always finishes what it starts. */
  readonly status: DeliveryStatus;
  /** The provider that was asked; null when it failed before one was (no address, no config). */
  readonly provider: string | null;
  /** Why it failed, e.g. 'missing_contact', 'smtp_550'; null when SENT. */
  readonly errorCode: string | null;
}

export interface SendNotificationResult {
  readonly notification: Notification;
  readonly deliveries: readonly DeliveryOutcome[];
}

export interface SendNotificationDependencies {
  readonly unitOfWork: UnitOfWork;
  readonly providers: ProviderResolver;
  readonly renderer: TemplateRenderer;
  readonly ids: IdGenerator;
  readonly clock: Clock;
}

/** A failure that happened before or during the provider call, ready to record. */
interface Failure {
  readonly errorCode: string;
  readonly detail: string;
  readonly retryable: boolean;
}

/** One delivery stored in step 1, with what step 2 needs to send it. */
interface PlannedDelivery {
  readonly delivery: Delivery;
  readonly channel: Channel;
  readonly content: TemplateContent;
}

// Timeline reasons are free text for people, but the column must not grow with whatever a
// provider chose to reply. 500 characters keeps every useful SMTP reply whole.
const MAX_REASON_LENGTH = 500;

export class SendNotification {
  constructor(private readonly deps: SendNotificationDependencies) {}

  /**
   * @throws UnknownRecipientError, NoTemplatesForEventError: nothing is stored.
   * Every other problem (no address, a missing variable, no provider, a provider saying no)
   * is a FAILED delivery in the result, not an exception: the request itself was fine.
   */
  async execute(command: SendNotificationCommand): Promise<SendNotificationResult> {
    const { notification, endUser, planned } = await this.store(command);
    // One channel after another, not in parallel: simpler to read and to reason about, and the
    // latency it adds is part of what M4's prove-it measures ("why Kafka").
    const deliveries: DeliveryOutcome[] = [];
    for (const item of planned) {
      deliveries.push(await this.deliver(notification, endUser, item));
    }
    return { notification, deliveries };
  }

  /** Step 1: one transaction that stores the request. */
  private async store(command: SendNotificationCommand): Promise<{
    notification: Notification;
    endUser: EndUser;
    planned: PlannedDelivery[];
  }> {
    const { unitOfWork, ids, clock } = this.deps;
    return unitOfWork.run(async ({ endUsers, templates, notifications, deliveries }) => {
      const endUser = await endUsers.findByExternalId(command.organizationId, command.to);
      if (endUser === undefined) throw new UnknownRecipientError();

      // Plan Section 6: every channel with a template for the event becomes a delivery, unless
      // the request narrows `channels`.
      const wanted = command.channels;
      const found = (
        await templates.findCurrentForEvent(command.organizationId, command.event)
      ).filter(({ template }) => wanted === undefined || wanted.includes(template.channel));
      if (found.length === 0) throw new NoTemplatesForEventError();

      const now = clock.now();
      const notification: Notification = {
        id: toNotificationId(ids.newId()),
        organizationId: command.organizationId,
        endUserId: endUser.id,
        event: command.event,
        payload: command.payload,
        category: null,
        critical: false,
        idempotency: null,
        scheduledAt: null,
        createdAt: now,
      };
      await notifications.add(notification);

      const planned: PlannedDelivery[] = [];
      for (const { template, version } of found) {
        const delivery = Delivery.create(
          {
            id: toDeliveryId(ids.newId()),
            organizationId: command.organizationId,
            notificationId: notification.id,
            channel: template.channel,
            // The exact version rendered below. A save during this request makes version N+1
            // current, but this delivery keeps N, and its history stays true.
            templateVersionId: version.id,
            scheduledAt: null,
          },
          { eventId: toDeliveryEventId(ids.newId()), at: now },
        );
        // Straight to PROCESSING: this request sends it right after the commit. M5 removes this
        // shortcut from the state machine, and deliveries go through QUEUED instead.
        delivery.transitionTo(DeliveryStatus.PROCESSING, {
          eventId: toDeliveryEventId(ids.newId()),
          reason: 'sending now (synchronous MVP)',
          at: now,
        });
        await deliveries.save(delivery);
        planned.push({ delivery, channel: template.channel, content: version });
      }
      return { notification, endUser, planned };
    });
  }

  /** Steps 2 and 3 for one delivery. Always ends SENT or FAILED. */
  private async deliver(
    notification: Notification,
    endUser: EndUser,
    { delivery, channel, content }: PlannedDelivery,
  ): Promise<DeliveryOutcome> {
    const to = addressFor(channel, endUser);
    if (to === null) {
      return this.failWithoutProvider(delivery, channel, {
        errorCode: 'missing_contact',
        detail: `The end user has no ${channel} address`,
        retryable: false,
      });
    }

    let rendered;
    try {
      rendered = renderMessage(this.deps.renderer, channel, content, notification.payload);
    } catch (error) {
      if (!(error instanceof TemplateOutputTooLargeError)) throw error;
      return this.failWithoutProvider(delivery, channel, {
        errorCode: 'template_output_too_large',
        detail: error.message,
        retryable: false,
      });
    }
    // Strict on send (agreed in step 2b): a message saying "Hi , your order  shipped" is worse
    // than none. Permanent, because the same payload renders the same way every time. Names
    // only, never values.
    if (rendered.missingVariables.length > 0) {
      return this.failWithoutProvider(delivery, channel, {
        errorCode: 'missing_variables',
        detail: `The payload has no value for: ${rendered.missingVariables.join(', ')}`,
        retryable: false,
      });
    }

    const resolution = await this.deps.providers.resolve(notification.organizationId, channel);
    if (!resolution.ok) return this.failWithoutProvider(delivery, channel, resolution);
    const provider = resolution.provider;

    const startedAt = this.deps.clock.now();
    const result = await provider.send({
      deliveryId: delivery.id,
      channel,
      to,
      subject: rendered.subject,
      body: rendered.body,
    });
    const finishedAt = this.deps.clock.now();

    return this.recordAttempt(delivery, channel, provider, {
      result: result.ok ? null : result,
      latencyMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
      at: finishedAt,
    });
  }

  /** Step 3 after a real provider call: final status and the attempt, in one transaction. */
  private async recordAttempt(
    delivery: Delivery,
    channel: Channel,
    provider: NotificationProvider,
    attempt: { result: Failure | null; latencyMs: number; at: Date },
  ): Promise<DeliveryOutcome> {
    const { ids, unitOfWork } = this.deps;
    const failure = attempt.result;
    delivery.assignProvider(provider.name);
    delivery.transitionTo(failure === null ? DeliveryStatus.SENT : DeliveryStatus.FAILED, {
      eventId: toDeliveryEventId(ids.newId()),
      reason: failure === null ? `accepted by ${provider.name}` : failureReason(failure),
      at: attempt.at,
    });
    await unitOfWork.run(async ({ deliveries, deliveryAttempts }) => {
      await deliveries.save(delivery);
      await deliveryAttempts.add({
        id: toDeliveryAttemptId(ids.newId()),
        organizationId: delivery.organizationId,
        deliveryId: delivery.id,
        provider: provider.name,
        // Always 1: the synchronous MVP tries once. Retries (M6) count up from here.
        attemptNo: 1,
        outcome: failure === null ? 'succeeded' : 'failed',
        errorCode: failure?.errorCode ?? null,
        retryable: failure?.retryable ?? false,
        latencyMs: attempt.latencyMs,
        createdAt: attempt.at,
      });
    });
    return {
      id: delivery.id,
      channel,
      status: delivery.status,
      provider: provider.name,
      errorCode: failure?.errorCode ?? null,
    };
  }

  /** Step 3 when no provider was called: FAILED with the reason on the timeline, no attempt. */
  private async failWithoutProvider(
    delivery: Delivery,
    channel: Channel,
    failure: Failure,
  ): Promise<DeliveryOutcome> {
    const { ids, clock, unitOfWork } = this.deps;
    delivery.transitionTo(DeliveryStatus.FAILED, {
      eventId: toDeliveryEventId(ids.newId()),
      reason: failureReason(failure),
      at: clock.now(),
    });
    await unitOfWork.run(({ deliveries }) => deliveries.save(delivery));
    return {
      id: delivery.id,
      channel,
      status: delivery.status,
      provider: null,
      errorCode: failure.errorCode,
    };
  }
}

/**
 * Where a channel's message goes for this person, or null if we have nowhere to send it.
 * Push has no device token in M4 and in-app has no inbox until M9 (agreed 2026-12-10).
 */
function addressFor(channel: Channel, endUser: EndUser): string | null {
  switch (channel) {
    case Channel.EMAIL:
      return endUser.email;
    case Channel.SMS:
      return endUser.phone;
    case Channel.PUSH:
    case Channel.IN_APP:
      return null;
  }
}

/**
 * The timeline text for a failure. A retryable failure still ends FAILED in M4, because nothing
 * would ever retry it (agreed 2026-12-10); the text says so, and the attempt row keeps
 * retryable = true. M6 turns these into RETRY_WAITING.
 */
function failureReason({ errorCode, detail, retryable }: Failure): string {
  const reason = `${errorCode}: ${detail}${retryable ? ' (retryable; no retries until M6)' : ''}`;
  return reason.length <= MAX_REASON_LENGTH ? reason : `${reason.slice(0, MAX_REASON_LENGTH - 1)}…`;
}
