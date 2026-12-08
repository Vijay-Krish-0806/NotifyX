/**
 * The public API's end-user contract: what `PUT /v1/end-users/{externalId}` accepts.
 *
 * An end user is a person in the CUSTOMER's product ("user 42 at Acme") whom NotifyX notifies.
 * The customer addresses them only by their own ID (externalId), never by ours, so they never
 * have to store a NotifyX ID.
 *
 * Why this lives in packages/contracts and not in the API: the same rules are needed in more
 * than one place. The API validates requests with them now; the dashboard validates its forms
 * with them (step 7); the OpenAPI document is generated from them (step 6). One definition means
 * the three can never disagree about what a valid phone number is.
 *
 * What is checked here is FORMAT. Meaning (lowercasing an email, tenant rules) belongs to core.
 */
import { z } from 'zod';

// The longest address SMTP can deliver to (RFC 5321 path limit).
const EMAIL_MAX_LENGTH = 254;
// RFC 5646 section 4.4.1: applications should handle language tags of at least 35 characters.
const LOCALE_MAX_LENGTH = 35;
// The longest IANA zone name today is 30 characters (America/Argentina/ComodRivadavia).
const TIMEZONE_MAX_LENGTH = 64;

/**
 * The customer's ID for a person: 1 to 128 characters of letters, digits and `. _ ~ @ : + -`.
 *
 * It travels in the URL path (/v1/end-users/{externalId}), so it excludes `/` (would split the
 * path), `?` and `#` (would end it), spaces and `%` (need encoding, and two spellings of one ID
 * would be one confusing bug). `@` and `+` are allowed so teams that use email addresses as IDs
 * can.
 */
export const END_USER_EXTERNAL_ID_PATTERN = /^[A-Za-z0-9._~@:+-]{1,128}$/;

export const endUserExternalIdSchema = z.string().regex(END_USER_EXTERNAL_ID_PATTERN, {
  error: 'Use 1 to 128 letters, digits or . _ ~ @ : + -',
});

/**
 * E.164, the international phone format SMS providers expect: '+', a country code that does
 * not start with 0, then up to 15 digits in total. No spaces or dashes: "+91 98765 43210" is
 * refused rather than guessed at, because a wrongly guessed number texts a stranger.
 */
const E164_PATTERN = /^\+[1-9]\d{1,14}$/;

/**
 * An IANA time zone name ("Asia/Kolkata", "America/Argentina/Buenos_Aires") or "UTC".
 *
 * Two checks, because neither is enough alone (both probed on Node 26.13.1, ICU 78.3):
 * - Intl.DateTimeFormat confirms the zone exists, but it also accepts offsets ("+05:30"),
 *   abbreviations ("EST", which it silently turns into America/Panama) and any capitalization.
 *   Quiet hours (M8) need a real zone with daylight-saving rules, not a fixed offset.
 * - The pattern requires the Area/Location shape, which rules those out.
 * Intl.supportedValuesOf('timeZone') is NOT used: it omits valid names such as "Asia/Kolkata"
 * and "UTC" (it lists the older "Asia/Calcutta" instead).
 *
 * The value is stored as sent, not as Intl resolves it: Intl renames "Asia/Kolkata" to the
 * outdated "Asia/Calcutta", and the customer should get back what they sent.
 */
const TIMEZONE_SHAPE = /^(?:UTC|[A-Z][A-Za-z_]*(?:\/[A-Z0-9][A-Za-z0-9_+-]*)+)$/;

function isKnownTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    // RangeError: no such zone. Any other error would also mean "cannot use this zone".
    return false;
  }
}

const timeZone = z
  .string()
  .max(TIMEZONE_MAX_LENGTH)
  .refine((value) => TIMEZONE_SHAPE.test(value) && isKnownTimeZone(value), {
    error: 'Use an IANA time zone name, such as "Asia/Kolkata" or "UTC"',
  });

/**
 * A BCP 47 language tag ("en-IN", "hi", "zh-Hant-TW"), returned in its canonical form, so
 * "en-in" is stored as "en-IN" and templates (M8) can match it exactly. The syntax check is
 * Intl's own; it accepts any well-formed tag, even one no one speaks ("english" is well-formed).
 */
const locale = z
  .string()
  .max(LOCALE_MAX_LENGTH)
  .transform((value, context) => {
    let canonical: string | undefined;
    try {
      canonical = Intl.getCanonicalLocales(value)[0];
    } catch {
      // RangeError: not a well-formed tag (e.g. "EN_IN", with an underscore).
      canonical = undefined;
    }
    if (canonical === undefined) {
      context.issues.push({
        code: 'custom',
        message: 'Use a BCP 47 language tag, such as "en-IN"',
        input: value,
      });
      return z.NEVER;
    }
    return canonical;
  });

/**
 * The body of PUT /v1/end-users/{externalId}: the WHOLE end user, replacing what was stored.
 *
 * PUT means "make the resource equal to this", so a field left out becomes null. Sending the
 * same body twice changes nothing the second time (idempotent), which is what lets a customer's
 * sync job retry blindly. To change one field, send all of them.
 *
 * strictObject: an unknown field is an error, not ignored. With replace semantics this matters:
 * a typo such as "emial" would otherwise be dropped silently, and the stored email wiped to null.
 */
export const putEndUserBodySchema = z.strictObject({
  email: z.email().max(EMAIL_MAX_LENGTH).nullable().default(null),
  phone: z
    .string()
    .regex(E164_PATTERN, { error: 'Use E.164 format, such as "+919876543210"' })
    .nullable()
    .default(null),
  locale: locale.nullable().default(null),
  timezone: timeZone.nullable().default(null),
});

/** A validated PUT body: every field present, null where the customer sent none. */
export type PutEndUserBody = z.output<typeof putEndUserBodySchema>;
