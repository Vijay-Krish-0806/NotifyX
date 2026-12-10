/**
 * Validation rules for the connection settings, shared by every app's config schema.
 *
 * The API and the worker each validate their own environment (they need different variables),
 * but a DATABASE_URL is a DATABASE_URL: both must apply the same rule, or one app could accept
 * a value the other rejects. Defining the rule once, next to the clients that use the value,
 * keeps them identical.
 */
import { z } from 'zod';

// One Kafka bootstrap address: host:port, e.g. 127.0.0.1:9094 or kafka:9092.
const KAFKA_BROKER_ADDRESS = /^[^\s:,]+:\d{1,5}$/;

/** postgres:// or postgresql://. It contains the password, so it must never be logged. */
export const databaseUrlSetting = z.url({ protocol: /^postgres(ql)?$/ });

/** redis:// or rediss:// (the TLS form). */
export const redisUrlSetting = z.url({ protocol: /^rediss?$/ });

/**
 * Comma-separated, because an environment variable can only hold one string:
 * "kafka-1:9092, kafka-2:9092" becomes ['kafka-1:9092', 'kafka-2:9092'].
 */
export const kafkaBrokersSetting = z
  .string()
  .transform((value) => value.split(',').map((broker) => broker.trim()))
  .pipe(z.array(z.string().regex(KAFKA_BROKER_ADDRESS)).min(1));

/**
 * PROVIDER_CONFIG_KEY: the AES-256 key for provider credentials (crypto/provider-config-cipher.ts),
 * as standard base64 of exactly 32 random bytes. Generate one with:
 *   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
 * A passphrase would not do: AES needs uniformly random key bytes, and a typed phrase has far
 * less than 256 bits of randomness. A secret: never log it.
 */
export const providerConfigKeySetting = z
  .base64()
  .transform((value) => new Uint8Array(Buffer.from(value, 'base64')))
  .refine((key) => key.length === 32, 'must be the base64 of exactly 32 bytes');
