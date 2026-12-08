import { describe, expect, it } from 'vitest';
import { endUserExternalIdSchema, putEndUserBodySchema } from './end-users.js';

/** The messages of a failed parse, by field, so a test names the field it expects to fail. */
function failures(body: unknown): Record<string, string> {
  const result = putEndUserBodySchema.safeParse(body);
  if (result.success) return {};
  return Object.fromEntries(
    result.error.issues.map((issue) => [issue.path.join('.'), issue.message]),
  );
}

describe('endUserExternalIdSchema', () => {
  it.each(['42', 'user_42', 'asha@acme.example', 'org:acme:user-42', 'a+b~c.d'])(
    'accepts %s',
    (id) => {
      expect(endUserExternalIdSchema.safeParse(id).success).toBe(true);
    },
  );

  it.each([
    ['an empty ID', ''],
    ['a slash, which would split the URL path', 'users/42'],
    ['a space', 'user 42'],
    ['a percent sign, which would need decoding', 'user%2042'],
    ['more than 128 characters', 'x'.repeat(129)],
  ])('rejects %s', (_reason, id) => {
    expect(endUserExternalIdSchema.safeParse(id).success).toBe(false);
  });
});

describe('putEndUserBodySchema', () => {
  it('accepts a full end user and keeps the values', () => {
    const body = {
      email: 'asha@acme.example',
      phone: '+919876543210',
      locale: 'en-IN',
      timezone: 'Asia/Kolkata',
    };

    expect(putEndUserBodySchema.parse(body)).toEqual(body);
  });

  it('turns every field left out into null (PUT replaces the whole user)', () => {
    expect(putEndUserBodySchema.parse({})).toEqual({
      email: null,
      phone: null,
      locale: null,
      timezone: null,
    });
  });

  it('rejects an unknown field, so a typo cannot silently wipe a value', () => {
    expect(putEndUserBodySchema.safeParse({ emial: 'asha@acme.example' }).success).toBe(false);
  });

  it('stores a language tag in its canonical form', () => {
    expect(putEndUserBodySchema.parse({ locale: 'zh-hant-tw' }).locale).toBe('zh-Hant-TW');
  });

  it('rejects a locale that is not a BCP 47 tag', () => {
    expect(failures({ locale: 'EN_IN' })).toHaveProperty('locale');
  });

  it('keeps a time zone exactly as sent, not renamed by Intl', () => {
    // Intl resolves "Asia/Kolkata" to the outdated "Asia/Calcutta"; the customer's spelling wins.
    expect(putEndUserBodySchema.parse({ timezone: 'Asia/Kolkata' }).timezone).toBe('Asia/Kolkata');
  });

  it.each(['UTC', 'America/Argentina/Buenos_Aires', 'Etc/GMT+5'])(
    'accepts the time zone %s',
    (timezone) => {
      expect(putEndUserBodySchema.safeParse({ timezone }).success).toBe(true);
    },
  );

  it.each([
    ['a zone that does not exist', 'Mars/Base'],
    ['a fixed offset, which has no daylight-saving rules', '+05:30'],
    ['an abbreviation Intl would silently reinterpret', 'EST'],
    ['the wrong capitalization', 'asia/kolkata'],
  ])('rejects %s as a time zone', (_reason, timezone) => {
    expect(failures({ timezone })).toHaveProperty('timezone');
  });

  it.each([
    ['spaces', '+91 98765 43210'],
    ['no country code', '9876543210'],
    ['a country code starting with 0', '+0123456789'],
    ['more than 15 digits', '+1234567890123456'],
  ])('rejects a phone number with %s', (_reason, phone) => {
    expect(failures({ phone })).toHaveProperty('phone');
  });

  it('rejects an email that is not an address', () => {
    expect(failures({ email: 'asha at acme' })).toHaveProperty('email');
  });
});
