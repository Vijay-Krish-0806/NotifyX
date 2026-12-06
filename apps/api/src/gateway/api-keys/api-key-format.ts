/**
 * The API key format, in one place: generate a key, check one, hash one.
 *
 *   nx_live_7Hq2LmX9aB3k_4kR8wZ0pQ…(43 characters)…Tn2yV1
 *   └─────── prefix ────┘└── secret, 256 bits ──┘└ crc ┘
 *
 * - "nx_live_": says what this string IS. A secret scanner (GitHub's, a pre-commit hook, a log
 *   filter) can recognise a NotifyX key by its start and flag it when someone commits or pastes
 *   one. "live" leaves room for test-mode keys later without a format change.
 * - prefix: 12 random base62 characters (about 71 bits). Stored in plain text, unique across
 *   tenants, so a request's key can be FOUND by prefix before anything is known about it
 *   (step 3b), and the dashboard can show which key is which. Knowing it does not help an
 *   attacker: all the security is in the secret.
 * - secret: 43 base62 characters. 62^43 is slightly more than 2^256, so it is as hard to
 *   guess as a 256-bit key. Never stored; only a hash of the whole key is.
 * - crc: a CRC32 checksum of everything before it, as 6 base62 characters (62^6 > 2^32). Not
 *   a security feature (anyone can compute a CRC); it tells a TYPO or a truncated copy-paste
 *   from a real key without asking the database, and lets scanners skip random look-alikes.
 *   GitHub's token format does the same.
 *
 * Why base62 (0-9, A-Z, a-z): base64url would put '_' and '-' INSIDE the random parts, and the
 * '_' separators would become ambiguous. Letters and digits only also means a double-click
 * selects the whole key in any terminal or editor.
 */
import { createHash, randomBytes } from 'node:crypto';
import { crc32 } from 'node:zlib';

const SCHEME = 'nx_live_';
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const PREFIX_LENGTH = 12;
const SECRET_LENGTH = 43;
const CHECKSUM_LENGTH = 6;
// 248 = 4 * 62: the largest multiple of 62 a byte can reach. See randomBase62.
const UNBIASED_BYTE_LIMIT = 248;

const KEY_FORMAT = new RegExp(
  `^(${SCHEME}[0-9A-Za-z]{${String(PREFIX_LENGTH)}})_` +
    `[0-9A-Za-z]{${String(SECRET_LENGTH)}}[0-9A-Za-z]{${String(CHECKSUM_LENGTH)}}$`,
);

export interface GeneratedApiKey {
  /** The whole key, for the customer. Shown once; never stored or logged. */
  readonly key: string;
  /** Its visible start, e.g. "nx_live_7Hq2LmX9aB3k": stored and shown. */
  readonly keyPrefix: string;
  /** What is stored instead of the key. */
  readonly keyHash: string;
}

export function generateApiKey(): GeneratedApiKey {
  const keyPrefix = SCHEME + randomBase62(PREFIX_LENGTH);
  const body = `${keyPrefix}_${randomBase62(SECRET_LENGTH)}`;
  const key = body + checksumOf(body);
  return { key, keyPrefix, keyHash: hashApiKey(key) };
}

/**
 * The prefix of a well-formed key with a correct checksum, or undefined. It says nothing about
 * whether the key exists or is valid: that needs the database (step 3b).
 */
export function parseApiKey(candidate: string): { readonly keyPrefix: string } | undefined {
  const match = KEY_FORMAT.exec(candidate);
  const keyPrefix = match?.[1];
  if (keyPrefix === undefined) return undefined;

  const body = candidate.slice(0, -CHECKSUM_LENGTH);
  return checksumOf(body) === candidate.slice(-CHECKSUM_LENGTH) ? { keyPrefix } : undefined;
}

/**
 * SHA-256, not argon2id: a slow hash protects secrets people CHOOSE (guessable). Nobody can
 * guess 256 random bits, so slowness would buy nothing and add ~30 ms to every API request.
 */
export function hashApiKey(key: string): string {
  return createHash('sha256').update(key).digest('base64url');
}

/**
 * `length` characters from the OS's cryptographic random source, each equally likely.
 *
 * The obvious `byte % 62` is subtly biased: a byte has 256 values, and 256 is not a multiple of
 * 62, so the first 8 characters (256 - 248) would come up more often than the rest. Rejecting
 * bytes from 248 up (rejection sampling) leaves 248 = 4 * 62 values, which map evenly. A
 * biased secret is easier to guess than its length suggests.
 */
function randomBase62(length: number): string {
  let result = '';
  while (result.length < length) {
    for (const byte of randomBytes(length)) {
      if (byte < UNBIASED_BYTE_LIMIT && result.length < length) result += BASE62.charAt(byte % 62);
    }
  }
  return result;
}

/** CRC32 of `body` as exactly CHECKSUM_LENGTH base62 digits (left-padded with '0'). */
function checksumOf(body: string): string {
  let value = crc32(body);
  let digits = '';
  for (let i = 0; i < CHECKSUM_LENGTH; i += 1) {
    digits = BASE62.charAt(value % 62) + digits;
    value = Math.floor(value / 62);
  }
  return digits;
}
