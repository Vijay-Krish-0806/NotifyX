/**
 * Stand-in SMS and push providers (NotificationProvider adapters) that talk to nothing.
 *
 * NotifyX has no real SMS gateway or push service locally (and should not need a Twilio account
 * to run). These adapters accept a message, check it the way a real provider would, and answer
 * the way a real provider would, so everything around them (the resolver, the use case, the
 * delivery_attempts rows, the dashboard) is exercised for real.
 *
 * MAGIC RECIPIENTS (agreed 2026-12-10). A few documented recipients always fail, one permanently
 * and one retryably, the way Twilio's test numbers and Stripe's test cards do. That lets a plain
 * curl show both failure paths in step 4. They are DETERMINISTIC on purpose: the same recipient
 * fails the same way every time, so a test or a demo never flakes. A random "fails 30% of the
 * time" provider is a different tool, for retries and circuit breakers, and comes in M6.
 *
 * They do not log the message: the recipient and body are personal data, and the delivery row
 * plus providerMessageId already show what was "sent".
 */
import {
  Channel,
  type NotificationProvider,
  type OutboundMessage,
  type SendResult,
} from '@notifyx/core';

/** Documented in docs/ARCHITECTURE.md ("Mock providers"). Reserved fictional numbers (555-01xx). */
export const MOCK_SMS_RECIPIENTS = {
  REJECTED: '+15550100001',
  UNAVAILABLE: '+15550100002',
} as const;

export const MOCK_PUSH_RECIPIENTS = {
  REJECTED: 'mock-token-rejected',
  UNAVAILABLE: 'mock-token-unavailable',
} as const;

/**
 * E.164, the same rule the public API applies to end users' phone numbers (packages/contracts).
 * Checked again here because an adapter cannot assume its caller validated: a real gateway
 * would refuse "98765 43210" too, and the mock must not be more forgiving than the real thing.
 */
const E164 = /^\+[1-9]\d{1,14}$/;

/** A device token: opaque to us, but never empty, never with whitespace, and bounded. */
const PUSH_TOKEN = /^\S{1,4096}$/;

interface MockBehaviour {
  readonly name: string;
  readonly channel: Channel;
  readonly isValidRecipient: (to: string) => boolean;
  readonly rejected: string;
  readonly unavailable: string;
}

/**
 * The shared behaviour. Two thin subclasses rather than one class with a `channel` argument, so
 * each is a separate type in the registry and reads like the real adapter it stands in for.
 */
abstract class MockProvider implements NotificationProvider {
  readonly name: string;
  readonly channel: Channel;

  protected constructor(private readonly behaviour: MockBehaviour) {
    this.name = behaviour.name;
    this.channel = behaviour.channel;
  }

  send(message: OutboundMessage): Promise<SendResult> {
    // Same contract as SmtpEmailProvider: the wrong channel is the caller's bug, so it fails
    // loudly. As a REJECTED promise, not a synchronous throw: SMTP's send is async, and callers
    // must see the same shape of failure from every adapter.
    if (message.channel !== this.channel) {
      return Promise.reject(new Error(`${this.name} cannot send ${message.channel} messages`));
    }
    const { isValidRecipient, rejected, unavailable } = this.behaviour;
    if (!isValidRecipient(message.to)) {
      return Promise.resolve({
        ok: false,
        retryable: false,
        errorCode: 'invalid_recipient',
        detail: `The recipient is not a valid ${this.channel} address`,
      });
    }
    if (message.to === rejected) {
      return Promise.resolve({
        ok: false,
        retryable: false,
        errorCode: 'mock_rejected',
        detail: 'Magic recipient: the mock provider refuses it for good',
      });
    }
    if (message.to === unavailable) {
      return Promise.resolve({
        ok: false,
        retryable: true,
        errorCode: 'mock_unavailable',
        detail: 'Magic recipient: the mock provider is "temporarily unavailable"',
      });
    }
    // Derived from the delivery id, so a resend of the same delivery gets the same id: what a
    // real provider that accepts an idempotency key would do (see OutboundMessage.deliveryId).
    return Promise.resolve({ ok: true, providerMessageId: `${this.name}-${message.deliveryId}` });
  }
}

/** Settings a tenant stores for mock_sms (validated in provider-types.ts). */
export interface MockSmsSettings {
  /** The sender number shown to the recipient. Kept so the config is shaped like a real one. */
  readonly from: string;
}

export class MockSmsProvider extends MockProvider {
  constructor(readonly settings: MockSmsSettings) {
    super({
      name: 'mock_sms',
      channel: Channel.SMS,
      isValidRecipient: (to) => E164.test(to),
      rejected: MOCK_SMS_RECIPIENTS.REJECTED,
      unavailable: MOCK_SMS_RECIPIENTS.UNAVAILABLE,
    });
  }
}

/** Settings a tenant stores for mock_push. */
export interface MockPushSettings {
  /** The app the tokens belong to, as FCM and APNs require. */
  readonly appId: string;
}

export class MockPushProvider extends MockProvider {
  constructor(readonly settings: MockPushSettings) {
    super({
      name: 'mock_push',
      channel: Channel.PUSH,
      isValidRecipient: (to) => PUSH_TOKEN.test(to),
      rejected: MOCK_PUSH_RECIPIENTS.REJECTED,
      unavailable: MOCK_PUSH_RECIPIENTS.UNAVAILABLE,
    });
  }
}
