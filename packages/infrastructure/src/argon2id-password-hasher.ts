/**
 * PasswordHasher (a core port) on Node's built-in argon2id (`crypto.argon2`, Node >= 24.7).
 *
 * Why argon2id: it is deliberately slow AND needs a lot of memory per guess. A stolen table of
 * SHA-256 hashes can be attacked at billions of guesses per second on a graphics card; argon2id
 * makes every single guess cost ~19 MiB of memory and tens of milliseconds, which graphics cards
 * cannot parallelize cheaply.
 *
 * Node gives us the raw function only (bytes in, bytes out), so this file adds the three things
 * a password library would:
 *   1. a fresh random salt per password, so equal passwords get different hashes and a
 *      precomputed table of common passwords is useless;
 *   2. the standard "PHC string" format, which stores the settings and salt next to the hash:
 *        $argon2id$v=19$m=19456,t=2,p=1$<salt, base64>$<hash, base64>
 *      so verify() can re-run the exact same computation, even after we raise the costs;
 *   3. a constant-time comparison of the result.
 */
import { argon2, type Argon2Parameters, randomBytes, timingSafeEqual } from 'node:crypto';
import type { PasswordHasher } from '@notifyx/core';

/** Cost settings. The defaults are OWASP's minimum for argon2id (checked 2026-12-03). */
export interface Argon2idCost {
  /** Memory per hash, in KiB. */
  readonly memoryKib: number;
  /** Passes over that memory. */
  readonly passes: number;
  /** Parallel lanes. */
  readonly parallelism: number;
}

export const OWASP_MINIMUM_COST: Argon2idCost = { memoryKib: 19_456, passes: 2, parallelism: 1 };

// 16 bytes of salt (128 bits) and a 32-byte hash are the sizes RFC 9106 recommends.
const SALT_BYTES = 16;
const HASH_BYTES = 32;
// Argon2 version 1.3, written as 19 (0x13) in the PHC string. It is the only current version.
const ARGON2_VERSION = 19;

// $argon2id$v=19$m=<memory>,t=<passes>,p=<lanes>$<salt>$<hash>, base64 without padding.
const PHC_PATTERN =
  /^\$argon2id\$v=19\$m=(?<memory>\d+),t=(?<passes>\d+),p=(?<lanes>\d+)\$(?<salt>[A-Za-z0-9+/]+)\$(?<hash>[A-Za-z0-9+/]+)$/;

export class Argon2idPasswordHasher implements PasswordHasher {
  /** Tests pass a tiny cost to stay fast; production uses the default. */
  constructor(private readonly cost: Argon2idCost = OWASP_MINIMUM_COST) {}

  async hash(password: string): Promise<string> {
    const salt = randomBytes(SALT_BYTES);
    const hash = await derive(password, salt, this.cost, HASH_BYTES);
    const { memoryKib, passes, parallelism } = this.cost;
    return (
      `$argon2id$v=${String(ARGON2_VERSION)}` +
      `$m=${String(memoryKib)},t=${String(passes)},p=${String(parallelism)}` +
      `$${toBase64(salt)}$${toBase64(hash)}`
    );
  }

  async verify(password: string, passwordHash: string): Promise<boolean> {
    const stored = parsePhc(passwordHash);
    // Same password + same salt + same settings = same bytes. The settings come from the
    // stored string, not from this.cost, so old hashes keep verifying after a cost increase.
    const candidate = await derive(password, stored.salt, stored.cost, stored.hash.length);
    // timingSafeEqual takes the same time however many leading bytes match. A plain `===`
    // stops at the first difference, and that timing difference can, in principle, be measured
    // to learn the hash byte by byte. Both buffers have the same length by construction.
    return timingSafeEqual(candidate, stored.hash);
  }
}

interface StoredHash {
  readonly cost: Argon2idCost;
  readonly salt: Buffer;
  readonly hash: Buffer;
}

function parsePhc(phc: string): StoredHash {
  const groups = PHC_PATTERN.exec(phc)?.groups;
  const { memory, passes, lanes, salt, hash } = groups ?? {};
  // The pattern guarantees all five groups when it matches; checking them one by one is what
  // lets TypeScript see that too, without non-null assertions.
  if (
    memory === undefined ||
    passes === undefined ||
    lanes === undefined ||
    salt === undefined ||
    hash === undefined
  ) {
    // Never include the string itself: it is a password hash, and it does not belong in logs.
    throw new Error('Stored password hash is not an argon2id PHC string');
  }
  return {
    cost: { memoryKib: Number(memory), passes: Number(passes), parallelism: Number(lanes) },
    salt: Buffer.from(salt, 'base64'),
    hash: Buffer.from(hash, 'base64'),
  };
}

/**
 * The async version runs on libuv's thread pool, so the ~30 ms of hashing does not block the
 * event loop: other requests keep being served meanwhile. argon2Sync would freeze the whole
 * API for every login.
 */
function derive(
  password: string,
  salt: Buffer,
  cost: Argon2idCost,
  hashBytes: number,
): Promise<Buffer> {
  const parameters: Argon2Parameters = {
    // NFKC makes visually identical input the same bytes: "é" typed as one character or as
    // "e" + a combining accent would otherwise be two different passwords. NIST SP 800-63B
    // recommends normalizing like this before hashing.
    message: password.normalize('NFKC'),
    nonce: salt,
    memory: cost.memoryKib,
    passes: cost.passes,
    parallelism: cost.parallelism,
    tagLength: hashBytes,
  };
  return new Promise((resolve, reject) => {
    argon2('argon2id', parameters, (error, derivedKey) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(derivedKey);
    });
  });
}

/** The PHC format uses standard base64 without the trailing '=' padding. */
function toBase64(bytes: Buffer): string {
  return bytes.toString('base64').replace(/=+$/, '');
}
