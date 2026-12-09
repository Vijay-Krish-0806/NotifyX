/**
 * Port: hands one rendered message to an outside service that delivers it (an SMTP server, an
 * SMS gateway, a push service).
 *
 * Patterns: this interface is the PORT; each provider (SMTP today, mock SMS and push in step 3b,
 * a flaky test provider in M6) is an ADAPTER, and the adapters are interchangeable STRATEGIES
 * for the same job. The use case that sends (M4 step 4) depends only on this file, so adding
 * a provider never edits it (Open/Closed), and core never imports an SMTP or HTTP library
 * (Dependency Inversion, hard rule 2).
 *
 * Why a result VALUE, not an exception, for a failed send: a provider failing is a normal,
 * expected outcome that the caller must ALWAYS decide about (record the attempt, retry, give
 * up). With a returned union the compiler makes the caller look at `ok` before it can read
 * anything else; a thrown error is easy to forget to catch, and then one bad address could
 * crash the whole batch it was in.
 */
import type { Channel } from '../delivery/channel.js';
import type { DeliveryId } from '../shared/ids.js';

/** One message for one recipient, already rendered (template/render.ts). */
export interface OutboundMessage {
  /**
   * The delivery this send is for. Also the idempotency key for providers that accept one:
   * if we send, crash before recording the result, and send again, such a provider drops the
   * second copy. SMTP has no such key, so for email a resend in that window is a duplicate
   * (at-least-once, plan Section 4).
   */
  readonly deliveryId: DeliveryId;
  readonly channel: Channel;
  /** Where it goes: an email address, a phone number, a device token, depending on channel. */
  readonly to: string;
  /** Required for email (template rules), null where the channel has none. */
  readonly subject: string | null;
  /** HTML for email, plain text for every other channel (same rule as renderMessage). */
  readonly body: string;
}

export type SendResult = SendSuccess | SendFailure;

export interface SendSuccess {
  readonly ok: true;
  /** The provider's id for the message (for email, the Message-ID header), for support and
   *  for matching a later delivery report (M6) to this delivery. */
  readonly providerMessageId: string;
}

export interface SendFailure {
  readonly ok: false;
  /**
   * Would the SAME message to the SAME provider have a fair chance later? True for timeouts,
   * dropped connections and "try again later" replies; false when the provider said no for
   * good (unknown mailbox, bad credentials). Retries (M6) are bounded, so when an adapter
   * cannot tell, it says true: a wrong "retryable" costs a few wasted attempts, a wrong
   * "permanent" silently loses a message.
   */
  readonly retryable: boolean;
  /**
   * Our own short, stable code, for example 'smtp_550' or 'timeout'. It is stored in
   * delivery_attempts.error_code and shown in the dashboard, so it must not change when a
   * library changes its error text.
   */
  readonly errorCode: string;
  /** The provider's own words, for logs. May contain the recipient's address (personal data);
   *  never contains credentials. */
  readonly detail: string;
}

export interface NotificationProvider {
  /** Which adapter this is, e.g. 'smtp'. Stored in delivery_attempts.provider. */
  readonly name: string;
  /** The one channel this provider can deliver. */
  readonly channel: Channel;

  /**
   * Resolves with a SendFailure for anything the provider or the network did wrong; it does not
   * reject for those. It may still throw for a caller's bug, such as a message for another
   * channel. Resolves within a bounded time: every adapter sets its own timeouts, because the
   * libraries' defaults are often minutes.
   */
  send(message: OutboundMessage): Promise<SendResult>;
}
