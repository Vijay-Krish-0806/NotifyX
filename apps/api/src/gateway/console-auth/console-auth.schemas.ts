/**
 * Request bodies for console sign-up and login.
 *
 * Password rules follow NIST SP 800-63B-4 (checked 2026-12-03):
 * - at least 15 characters, because for now the password is the only factor (no MFA);
 * - accept at least 64 characters, so people can use passphrases; we allow up to 256;
 * - NO composition rules ("must contain a digit and a symbol"): they push people to
 *   "Password1!" without making passwords meaningfully harder to guess.
 * Length counts characters as people see them (Unicode code points), not UTF-16 units, so an
 * emoji counts as one character.
 *
 * The upper limits exist to bound work and storage: without them, a 10 MB "password" would be
 * hashed in full.
 */
import { z } from 'zod';

const PASSWORD_MIN_CHARACTERS = 15;
const PASSWORD_MAX_CHARACTERS = 256;
// The longest address SMTP can deliver to (RFC 5321 path limit).
const EMAIL_MAX_LENGTH = 254;
const ORGANIZATION_NAME_MAX_LENGTH = 100;

// Array.from walks a string by code point, so a surrogate pair (most emoji) counts once.
const characterCount = (value: string): number => Array.from(value).length;

const newPassword = z
  .string()
  .refine((value) => characterCount(value) >= PASSWORD_MIN_CHARACTERS, {
    error: `Must be at least ${String(PASSWORD_MIN_CHARACTERS)} characters`,
  })
  .refine((value) => characterCount(value) <= PASSWORD_MAX_CHARACTERS, {
    error: `Must be at most ${String(PASSWORD_MAX_CHARACTERS)} characters`,
  });

export const registerBodySchema = z.object({
  organizationName: z.string().trim().min(1).max(ORGANIZATION_NAME_MAX_LENGTH),
  email: z.email().max(EMAIL_MAX_LENGTH),
  password: newPassword,
});

/**
 * Login checks only the shape, not the password rules: the rules apply when a password is
 * chosen, and telling a login attempt "too short" would only reveal the policy.
 */
export const loginBodySchema = z.object({
  email: z.string().min(1).max(EMAIL_MAX_LENGTH),
  password: z
    .string()
    .min(1)
    .refine((value) => characterCount(value) <= PASSWORD_MAX_CHARACTERS, {
      error: `Must be at most ${String(PASSWORD_MAX_CHARACTERS)} characters`,
    }),
});
