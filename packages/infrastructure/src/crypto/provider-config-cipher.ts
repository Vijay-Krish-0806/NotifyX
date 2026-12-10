/**
 * Encrypts a tenant's provider settings (SMTP password, SMS API key, ...) for
 * provider_configs.config_encrypted, and decrypts them when a provider is built (hard rule 6:
 * never store provider credentials in plain text).
 *
 * AES-256-GCM, from Node's built-in crypto (no library). GCM is AUTHENTICATED encryption: besides
 * hiding the data it produces a 16-byte tag, and decryption refuses any blob whose bytes changed
 * since encryption. Plain AES-CBC would happily decrypt a tampered blob into garbage, or into
 * attacker-chosen settings.
 *
 * Stored layout (one bytea):
 *
 *   [ version: 1 byte ][ iv: 12 bytes ][ tag: 16 bytes ][ ciphertext: rest ]
 *
 * - version: which key encrypted it. Rotating the key later means adding a version 2 key and
 *   encrypting new rows with it, while old rows still decrypt with version 1. No big-bang
 *   re-encryption of every row on the day the key leaks (agreed 2026-12-09).
 * - iv: 12 random bytes, NEW FOR EVERY ENCRYPTION. GCM with the same key and the same IV twice
 *   leaks the XOR of both plaintexts and lets an attacker forge tags: the one mistake that
 *   breaks GCM completely. 12 random bytes make a repeat negligible (NIST SP 800-38D, 8.3, caps
 *   one key at 2^32 random-IV encryptions; we do one per saved config).
 * - tag: GCM's authentication tag.
 *
 * BINDING TO THE ROW. The organization id, channel and provider type are fed in as "additional
 * authenticated data" (AAD): not encrypted, not stored in the blob, but covered by the tag.
 * Decryption must be given the same three values. So if someone with write access to the table
 * copies Acme's blob into Globex's row, decrypting it there FAILS instead of handing Globex
 * Acme's SMTP password. Without AAD, any valid blob would decrypt anywhere.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { Channel, JsonObject } from '@notifyx/core';

const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = 1 + IV_BYTES + TAG_BYTES;

/**
 * The version of the key in PROVIDER_CONFIG_KEY. There is one key today. A rotation adds a new
 * variable for the new key, makes it current with version 2, and keeps this one as `previous`.
 */
export const PROVIDER_CONFIG_KEY_VERSION = 1;

export interface CipherKey {
  /** 1 to 255: stored in the blob's first byte. */
  readonly version: number;
  /** 32 random bytes. A secret: never log it. */
  readonly key: Uint8Array;
}

/** The row a blob belongs to. Decryption must get the same values encryption got. */
export interface ProviderConfigBinding {
  readonly organizationId: string;
  readonly channel: Channel;
  /** Which adapter the config is for, e.g. 'smtp'. */
  readonly type: string;
}

/**
 * A blob could not be decrypted. The reason is safe to log; it never includes the key, the
 * plaintext or the blob. 'authentication_failed' means: wrong key, wrong row (the binding), or
 * the bytes were changed. GCM cannot tell which, and must not: telling would help an attacker.
 */
export class ProviderConfigDecryptionError extends Error {
  constructor(
    readonly reason:
      'malformed' | 'unknown_key_version' | 'authentication_failed' | 'not_an_object',
  ) {
    super(`Provider config could not be decrypted: ${reason}`);
    this.name = 'ProviderConfigDecryptionError';
  }
}

export class ProviderConfigCipher {
  private readonly current: CipherKey;
  private readonly keysByVersion: ReadonlyMap<number, Uint8Array>;

  /**
   * @param current encrypts every new blob, and decrypts its own.
   * @param previous older keys, only for decrypting rows written before a rotation.
   */
  constructor(current: CipherKey, previous: readonly CipherKey[] = []) {
    const keys = new Map<number, Uint8Array>();
    for (const { version, key } of [current, ...previous]) {
      if (!Number.isInteger(version) || version < 1 || version > 255) {
        throw new Error(`Provider config key version must be 1-255, got ${String(version)}`);
      }
      if (key.length !== KEY_BYTES) {
        // The length only, never the key.
        throw new Error(
          `Provider config key ${String(version)} must be ${String(KEY_BYTES)} bytes`,
        );
      }
      if (keys.has(version)) {
        throw new Error(`Provider config key version ${String(version)} is given twice`);
      }
      keys.set(version, key);
    }
    this.current = current;
    this.keysByVersion = keys;
  }

  encrypt(config: JsonObject, binding: ProviderConfigBinding): Uint8Array<ArrayBuffer> {
    const version = Uint8Array.of(this.current.version);
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.current.key, iv, { authTagLength: TAG_BYTES });
    cipher.setAAD(additionalData(version, binding));
    const ciphertext = Buffer.concat([
      cipher.update(JSON.stringify(config), 'utf8'),
      cipher.final(),
    ]);
    // getAuthTag is only valid after final(): the tag covers everything encrypted.
    const tag = cipher.getAuthTag();
    // A plain Uint8Array copy, the type Prisma uses for Bytes columns.
    return new Uint8Array(Buffer.concat([version, iv, tag, ciphertext]));
  }

  /** @throws ProviderConfigDecryptionError */
  decrypt(blob: Uint8Array, binding: ProviderConfigBinding): JsonObject {
    if (blob.length < HEADER_BYTES) throw new ProviderConfigDecryptionError('malformed');
    const version = blob.subarray(0, 1);
    const key = this.keysByVersion.get(version[0] ?? 0);
    if (key === undefined) throw new ProviderConfigDecryptionError('unknown_key_version');
    const iv = blob.subarray(1, 1 + IV_BYTES);
    const tag = blob.subarray(1 + IV_BYTES, HEADER_BYTES);
    const ciphertext = blob.subarray(HEADER_BYTES);

    const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(additionalData(version, binding));
    decipher.setAuthTag(tag);
    let plaintext: string;
    try {
      // final() is where GCM checks the tag. Until it returns, the decrypted bytes are
      // unverified and must not be used: that is why nothing is parsed before this line.
      plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    } catch {
      throw new ProviderConfigDecryptionError('authentication_failed');
    }
    const config: unknown = JSON.parse(plaintext);
    if (typeof config !== 'object' || config === null || Array.isArray(config)) {
      throw new ProviderConfigDecryptionError('not_an_object');
    }
    return config as JsonObject;
  }
}

/**
 * The AAD: the version byte (so a blob cannot be relabelled to another key version) and the
 * row's identity. The fields are joined with a separator no id, channel or type can contain,
 * so two different bindings can never produce the same bytes.
 */
function additionalData(version: Uint8Array, binding: ProviderConfigBinding): Buffer {
  const identity = [
    'notifyx.provider_config',
    binding.organizationId,
    binding.channel,
    binding.type,
  ];
  return Buffer.concat([version, Buffer.from(identity.join('\n'), 'utf8')]);
}
