/**
 * An email address in its one stored form: trimmed and lowercased.
 *
 * Why normalize at all: without it, "Asha@Acme.com" and "asha@acme.com" become two accounts,
 * and the unique constraint on members.email cannot see that they are the same person. Login
 * would also fail for anyone who types their address with different capitals than at sign-up.
 *
 * Lowercasing the part before the @ is, strictly, not what the email standard says (RFC 5321
 * lets a mail server treat it as case-sensitive), but in practice no major provider does, and
 * every large site normalizes this way.
 *
 * A branded type, like the IDs: a function that wants an EmailAddress cannot be handed a raw
 * string by mistake, so "forgot to normalize before the lookup" is a compile error.
 */
declare const brand: unique symbol;

export type EmailAddress = string & { readonly [brand]: 'EmailAddress' };

export function normalizeEmail(raw: string): EmailAddress {
  return raw.trim().toLowerCase() as EmailAddress;
}
