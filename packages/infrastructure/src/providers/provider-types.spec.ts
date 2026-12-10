/**
 * The provider type registry: valid settings build the right adapter; wrong settings become a
 * list of problems that names fields and never repeats their values (they may be passwords).
 */
import { Channel } from '@notifyx/core';
import { describe, expect, it } from 'vitest';
import { MockPushProvider, MockSmsProvider } from './mock-providers.js';
import { PROVIDER_TYPES, type ProviderType } from './provider-types.js';
import { SmtpEmailProvider } from './smtp-email-provider.js';

function type(name: string): ProviderType {
  const found = PROVIDER_TYPES.get(name);
  if (found === undefined) throw new Error(`no provider type ${name}`);
  return found;
}

const smtp = { host: 'smtp.example', port: 587, secure: false, from: 'app@shop.example' };

describe('PROVIDER_TYPES', () => {
  it.each([
    ['smtp', Channel.EMAIL, smtp, SmtpEmailProvider],
    ['mock_sms', Channel.SMS, { from: '+15550109999' }, MockSmsProvider],
    ['mock_push', Channel.PUSH, { appId: 'demo-app' }, MockPushProvider],
  ])('builds %s for %s from valid settings', (name, channel, settings, adapter) => {
    const built = type(name).build(settings);

    expect(type(name).channel).toBe(channel);
    expect(built.ok && built.provider).toBeInstanceOf(adapter);
  });

  it('accepts SMTP settings with a login', () => {
    const built = type('smtp').build({ ...smtp, auth: { user: 'apikey', pass: 's3cret' } });

    expect(built.ok).toBe(true);
  });

  it('names every wrong field, without repeating any value', () => {
    const built = type('smtp').build({
      host: '',
      port: 'not-a-port-hunter2',
      secure: false,
      auth: { user: 'apikey', pass: 7 },
      from: 'hunter2-not-an-email',
    });

    expect(built.ok).toBe(false);
    if (built.ok) return;
    expect(built.problems).toEqual([
      'host: too_small',
      'port: invalid_type',
      'auth.pass: invalid_type',
      'from: invalid_format',
    ]);
    expect(built.problems.join(' ')).not.toContain('hunter2');
  });

  it('refuses an unknown key instead of silently dropping it (a typo would vanish)', () => {
    const built = type('smtp').build({ ...smtp, secure_: true });

    expect(built).toEqual({ ok: false, problems: ['(settings): unrecognized_keys secure_'] });
  });

  it('refuses a mock_sms sender that is not E.164', () => {
    expect(type('mock_sms').build({ from: '5550109999' })).toEqual({
      ok: false,
      problems: ['from: invalid_format'],
    });
  });

  it('has no entry for names inherited from Object.prototype', () => {
    expect(PROVIDER_TYPES.get('constructor')).toBeUndefined();
    expect(PROVIDER_TYPES.get('__proto__')).toBeUndefined();
  });
});
