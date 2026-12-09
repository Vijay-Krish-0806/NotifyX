/**
 * NotificationProvider (a core port) for email over SMTP, on nodemailer 10.6.5.
 *
 * Locally the SMTP server is Mailpit (an inbox that keeps everything, at http://127.0.0.1:8025);
 * in production it would be the tenant's own SMTP relay. Which server and credentials to use
 * comes in through the constructor: in M4 step 3b a factory decrypts the tenant's
 * provider_configs row and builds one of these per send. Credentials therefore exist only here,
 * in memory, for the length of one send (plan: "decrypted only in the adapter").
 *
 * One connection per message (nodemailer's default, no pool): each send pays a TCP + EHLO
 * handshake, a few ms to a local server. Fine for the synchronous MVP; pooling belongs with the
 * channel workers (M6), where one process sends many messages in a row.
 */
import {
  Channel,
  type NotificationProvider,
  type OutboundMessage,
  type SendResult,
} from '@notifyx/core';
import nodemailer, { type Transporter } from 'nodemailer';
import { CONNECT_TIMEOUT_MS } from '../connection-timeouts.js';
import { classifySmtpError } from './smtp-errors.js';

export interface SmtpSettings {
  readonly host: string;
  readonly port: number;
  /**
   * true: TLS from the first byte (port 465). false: plain connection, upgraded with STARTTLS
   * if the server offers it (ports 587 and 25; Mailpit offers nothing, so it stays plain).
   */
  readonly secure: boolean;
  /** Absent for servers that need no login, such as Mailpit. */
  readonly auth?: { readonly user: string; readonly pass: string };
  /** The sender, e.g. "notifications@shop.example". Also the domain of our Message-IDs. */
  readonly from: string;
}

/**
 * Exactly one plain address, "local@domain": no display name, no list, no angle brackets.
 *
 * nodemailer reads a `to` of "a@x.com, b@y.org" as TWO recipients and sends to both (checked on
 * 10.6.5 against Mailpit). An end user's email comes from a tenant's API call, so without this
 * check one end-user record could copy a message, password-reset links included, to any
 * address. Full RFC 5322 syntax allows more (quoted local parts), which no real signup form
 * produces; refusing those is the safe trade.
 */
const SINGLE_ADDRESS = /^[^\s@,;:<>()[\]"\\]+@[^\s@,;:<>()[\]"\\]+$/;

/**
 * Bounded waits. nodemailer's defaults are 2 minutes to connect, 30 s for the greeting and
 * 10 minutes of socket silence: a dead SMTP host would hold a synchronous API request (step 4)
 * for minutes. With these, a send fails within about 20 s at worst, as a retryable 'timeout'.
 */
const GREETING_TIMEOUT_MS = 5_000;
const SOCKET_TIMEOUT_MS = 15_000;
const DNS_TIMEOUT_MS = 2_000;

export class SmtpEmailProvider implements NotificationProvider {
  readonly name = 'smtp';
  readonly channel = Channel.EMAIL;

  private readonly transporter: Transporter;
  private readonly from: string;
  private readonly messageIdDomain: string;

  constructor(settings: SmtpSettings) {
    // A bad sender is the tenant's configuration, found once here rather than on every send.
    if (!SINGLE_ADDRESS.test(settings.from)) {
      throw new Error('SMTP settings: "from" must be a single plain email address');
    }
    this.from = settings.from;
    this.messageIdDomain = settings.from.slice(settings.from.lastIndexOf('@') + 1);
    this.transporter = nodemailer.createTransport({
      host: settings.host,
      port: settings.port,
      secure: settings.secure,
      auth: settings.auth,
      // With a password on a plain connection, STARTTLS must succeed: otherwise a server (or
      // anyone in the middle) that does not offer it would receive the password in clear text.
      // Without a password (Mailpit) there is nothing secret to protect in the handshake.
      requireTLS: settings.auth !== undefined && !settings.secure,
      connectionTimeout: CONNECT_TIMEOUT_MS,
      greetingTimeout: GREETING_TIMEOUT_MS,
      socketTimeout: SOCKET_TIMEOUT_MS,
      dnsTimeout: DNS_TIMEOUT_MS,
      // nodemailer can read message parts from a file path or a URL. We only ever pass strings,
      // so turn both off: if a later change passed a template value as `{ path }`, a tenant
      // could otherwise mail themselves our server's files.
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  }

  async send(message: OutboundMessage): Promise<SendResult> {
    // A message for another channel is the caller's bug (the factory picked the wrong
    // provider), not a delivery failure, so it throws instead of becoming a SendFailure.
    if (message.channel !== Channel.EMAIL) {
      throw new Error(`SmtpEmailProvider cannot send ${message.channel} messages`);
    }
    if (!SINGLE_ADDRESS.test(message.to)) {
      // Retrying cannot fix the address, so it is permanent.
      return {
        ok: false,
        retryable: false,
        errorCode: 'invalid_recipient',
        detail: 'The recipient is not a single plain email address',
      };
    }

    try {
      const info = await this.transporter.sendMail({
        from: this.from,
        to: message.to,
        // Template rules make the subject required for email; '' is only a fallback for the
        // type, never expected. (Header injection is not a risk here: nodemailer folds a CR/LF
        // in a subject into a space, checked on 10.6.5.)
        subject: message.subject ?? '',
        html: message.body,
        // Our own Message-ID, from the delivery id, instead of a random one. SMTP has no
        // idempotency key, so it cannot stop a resend; but a resent copy carries the same
        // Message-ID as the first, so mail logs and support can see it is the same message.
        messageId: `<${message.deliveryId}@${this.messageIdDomain}>`,
      });
      return { ok: true, providerMessageId: info.messageId };
    } catch (error) {
      return classifySmtpError(error);
    }
  }
}
