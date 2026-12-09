/**
 * Turns whatever nodemailer threw into core's SendFailure: our own stable error code, and the
 * one decision the sender needs: retry or give up?
 *
 * SMTP answers every command with a three-digit reply code (RFC 5321, section 4.2.1):
 *   2yz  done
 *   4yz  "not now": a full mailbox, greylisting, the server is busy. Retrying later can work.
 *   5yz  "never": unknown mailbox, refused sender, policy. The same message gets the same no.
 *        503 (bad sequence of commands) is the exception: the session was in the wrong state,
 *        not the message at fault.
 * nodemailer 10 reads the code for us: it sets `responseCode` and `permanent` (true for 5yz
 * except 503) on errors that carry a reply. Errors that never got a reply (connection refused,
 * timeout, TLS) carry only nodemailer's own `code`, mapped by hand below.
 *
 * Verified on nodemailer 10.6.4 against Mailpit v1.34.0: a refused recipient throws
 * { code: 'EENVELOPE', responseCode: 550, permanent: true }; a closed port throws
 * { code: 'ESOCKET', originalCode: 'ECONNREFUSED' } with no responseCode.
 */
import type { SendFailure } from '@notifyx/core';
import type { NodemailerError } from 'nodemailer';

/**
 * Codes of failures that are the SENDER's configuration, not the moment: wrong password, a
 * server that refuses our TLS settings, a malformed setting. Retrying the same provider with the
 * same settings fails the same way, so they are permanent until someone fixes the settings.
 */
const CONFIGURATION_FAILURES: Readonly<Record<string, string>> = {
  EAUTH: 'auth_failed',
  ENOAUTH: 'auth_failed',
  ETLS: 'tls_failed',
  EREQUIRETLS: 'tls_failed',
  ECONFIG: 'provider_misconfigured',
};

/** Codes of failures of the network or the server's availability: worth another try. */
const TRANSIENT_FAILURES: Readonly<Record<string, string>> = {
  // A timeout is the one AMBIGUOUS case: if it hits after the message data was sent, the server
  // may have accepted it, and a retry sends a second copy. That is the at-least-once window
  // (plan Section 4); SMTP gives us no way to ask "did you get it?".
  ETIMEDOUT: 'timeout',
  ECONNECTION: 'connection_failed',
  ESOCKET: 'connection_failed',
  EDNS: 'connection_failed',
};

export function classifySmtpError(error: unknown): SendFailure {
  if (!(error instanceof Error)) {
    return { ok: false, retryable: true, errorCode: 'unknown', detail: String(error) };
  }
  const smtpError = error as NodemailerError;
  const detail = smtpError.message;

  // A reply code is the server's own verdict, so it wins over nodemailer's category: an EAUTH
  // with "454 Temporary authentication failure" is worth retrying, one with "535" is not.
  if (typeof smtpError.responseCode === 'number') {
    return {
      ok: false,
      // Only an explicit `permanent: true` means give up. If a future nodemailer stopped
      // setting the flag, we would retry permanent errors (a few wasted attempts) rather than
      // drop temporary ones (lost messages).
      retryable: smtpError.permanent !== true,
      errorCode: `smtp_${String(smtpError.responseCode)}`,
      detail,
    };
  }

  const code = smtpError.code ?? '';
  const configurationFailure = CONFIGURATION_FAILURES[code];
  if (configurationFailure !== undefined) {
    return { ok: false, retryable: false, errorCode: configurationFailure, detail };
  }
  const transientFailure = TRANSIENT_FAILURES[code];
  if (transientFailure !== undefined) {
    return { ok: false, retryable: true, errorCode: transientFailure, detail };
  }
  // Something we have not classified. Retries are bounded (M6), so guessing "retryable" costs a
  // few attempts at most; guessing "permanent" would drop a message that might have gone out.
  return { ok: false, retryable: true, errorCode: 'unknown', detail };
}
