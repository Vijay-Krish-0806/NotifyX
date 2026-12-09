import { describe, expect, it } from 'vitest';
import { classifySmtpError } from './smtp-errors.js';

/** Builds an error shaped like the ones nodemailer throws (fields as seen on 10.6.4). */
function smtpError(fields: { code?: string; responseCode?: number; permanent?: boolean }): Error {
  return Object.assign(new Error('server said no'), fields);
}

describe('classifySmtpError', () => {
  it.each([
    // [what happened, error fields, retryable, errorCode]
    [
      'mailbox unknown (550)',
      { code: 'EENVELOPE', responseCode: 550, permanent: true },
      false,
      'smtp_550',
    ],
    [
      'mailbox full, try later (452)',
      { code: 'EENVELOPE', responseCode: 452, permanent: false },
      true,
      'smtp_452',
    ],
    [
      'service closing (421)',
      { code: 'EMESSAGE', responseCode: 421, permanent: false },
      true,
      'smtp_421',
    ],
    [
      'bad command sequence (503)',
      { code: 'EPROTOCOL', responseCode: 503, permanent: false },
      true,
      'smtp_503',
    ],
    [
      'wrong password (535)',
      { code: 'EAUTH', responseCode: 535, permanent: true },
      false,
      'smtp_535',
    ],
    [
      'auth temporarily down (454)',
      { code: 'EAUTH', responseCode: 454, permanent: false },
      true,
      'smtp_454',
    ],
    ['reply code but no permanent flag', { code: 'EMESSAGE', responseCode: 554 }, true, 'smtp_554'],
    ['credentials missing', { code: 'ENOAUTH' }, false, 'auth_failed'],
    ['STARTTLS failed', { code: 'ETLS' }, false, 'tls_failed'],
    ['bad setting', { code: 'ECONFIG' }, false, 'provider_misconfigured'],
    ['timed out', { code: 'ETIMEDOUT' }, true, 'timeout'],
    ['connection refused', { code: 'ESOCKET' }, true, 'connection_failed'],
    ['connection dropped', { code: 'ECONNECTION' }, true, 'connection_failed'],
    ['host not found', { code: 'EDNS' }, true, 'connection_failed'],
    ['a code we never mapped', { code: 'ESOMETHINGNEW' }, true, 'unknown'],
    ['no code at all', {}, true, 'unknown'],
  ])('%s', (_case, fields, retryable, errorCode) => {
    expect(classifySmtpError(smtpError(fields))).toEqual({
      ok: false,
      retryable,
      errorCode,
      detail: 'server said no',
    });
  });

  it('treats a thrown non-Error as unknown and retryable', () => {
    expect(classifySmtpError('boom')).toEqual({
      ok: false,
      retryable: true,
      errorCode: 'unknown',
      detail: 'boom',
    });
  });
});
