/**
 * Public surface of @notifyx/infrastructure: the only file apps import from.
 *
 * Anything not exported here is internal to the package. Apps depend on this list, not on the
 * file layout, so files inside the package can move without breaking either app.
 */
export {
  type Argon2idCost,
  Argon2idPasswordHasher,
  OWASP_MINIMUM_COST,
} from './argon2id-password-hasher.js';
export { CONNECT_TIMEOUT_MS } from './connection-timeouts.js';
export {
  PROVIDER_CONFIG_KEY_VERSION,
  ProviderConfigCipher,
} from './crypto/provider-config-cipher.js';
export { createPrismaClient } from './database/prisma-client.js';
// The repositories are deliberately not exported: they are reachable only through the Unit of
// Work, so every write runs inside a transaction (see prisma-unit-of-work.ts).
export { PrismaUnitOfWork } from './database/prisma-unit-of-work.js';
export { type InfrastructureOptions } from './infrastructure-options.js';
export { InfrastructureModule } from './infrastructure.module.js';
export { KafkaAdminClient } from './kafka-admin.client.js';
export {
  CLOCK,
  ID_GENERATOR,
  PASSWORD_HASHER,
  PROVIDER_RESOLVER,
  TEMPLATE_RENDERER,
  UNIT_OF_WORK,
} from './port-tokens.js';
export { PostgresClient } from './postgres.client.js';
export { RedisClient } from './redis.client.js';
export {
  databaseUrlSetting,
  kafkaBrokersSetting,
  providerConfigKeySetting,
  redisUrlSetting,
} from './settings.js';
export { SystemClock } from './system-clock.js';
export { MOCK_PUSH_RECIPIENTS, MOCK_SMS_RECIPIENTS } from './providers/mock-providers.js';
export { PrismaProviderResolver } from './providers/prisma-provider-resolver.js';
export { SmtpEmailProvider, type SmtpSettings } from './providers/smtp-email-provider.js';
export { MustacheTemplateRenderer } from './templating/mustache-template-renderer.js';
export { UuidV7IdGenerator } from './uuid-v7-id-generator.js';
