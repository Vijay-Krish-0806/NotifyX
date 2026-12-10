/**
 * The REGISTRY of provider types: for each `provider_configs.type`, which channel it serves,
 * what its settings must look like, and how to build its adapter.
 *
 * Pattern: a registry-based FACTORY. Without it, the resolver would grow a switch:
 *
 *     if (type === 'smtp') return new SmtpEmailProvider(...)
 *     else if (type === 'mock_sms') ...
 *
 * and every new provider would edit that switch. Here, adding Twilio means adding one entry
 * below (and its adapter file); the resolver and the use case stay untouched (Open/Closed).
 *
 * Why validate the decrypted settings with zod: they were written by a tenant (or by our seed)
 * at some earlier time, maybe by an older version of this code. TypeScript types do not exist at
 * runtime, so `JSON.parse` output typed as SmtpSettings could still be missing `host`, and
 * nodemailer would then quietly try localhost. A schema turns "wrong settings" into one clear,
 * permanent failure, found before any network call.
 */
import { Channel, type JsonObject, type NotificationProvider } from '@notifyx/core';
import { z } from 'zod';
import { MockPushProvider, MockSmsProvider } from './mock-providers.js';
import { SmtpEmailProvider } from './smtp-email-provider.js';

export type ProviderBuild =
  | { readonly ok: true; readonly provider: NotificationProvider }
  /** `problems` name the fields that are wrong, never their values: a value may be a password. */
  | { readonly ok: false; readonly problems: readonly string[] };

export interface ProviderType {
  readonly channel: Channel;
  /** Validates decrypted settings and builds the adapter. Never throws for bad settings. */
  build(settings: JsonObject): ProviderBuild;
}

/**
 * Pairs a schema with the constructor that needs exactly what the schema produces. The generic
 * is used only here: the returned ProviderType has no type parameter, so entries for different
 * providers (with different settings types) fit in one map.
 */
function providerType<TSettings>(
  channel: Channel,
  schema: z.ZodType<TSettings>,
  create: (settings: TSettings) => NotificationProvider,
): ProviderType {
  return {
    channel,
    build(settings) {
      const parsed = schema.safeParse(settings);
      if (!parsed.success) {
        // Path and issue code only. zod's messages are not used: some quote the input.
        const problems = parsed.error.issues.map((issue) => {
          const path = issue.path.length > 0 ? issue.path.join('.') : '(settings)';
          const keys = issue.code === 'unrecognized_keys' ? ` ${issue.keys.join(', ')}` : '';
          return `${path}: ${issue.code}${keys}`;
        });
        return { ok: false, problems };
      }
      try {
        return { ok: true, provider: create(parsed.data) };
      } catch (error) {
        // An adapter's own constructor check (e.g. SMTP's single-address rule for `from`). Its
        // messages are written by us and carry no settings values.
        return { ok: false, problems: [error instanceof Error ? error.message : 'invalid'] };
      }
    },
  };
}

const nonEmpty = z.string().min(1).max(1000);

/**
 * strictObject: an unknown key is refused, not silently dropped. A typo such as "secure_" would
 * otherwise vanish and the connection would quietly use the default.
 */
const smtpSettings = z.strictObject({
  host: nonEmpty,
  port: z.int().min(1).max(65_535),
  secure: z.boolean(),
  auth: z.strictObject({ user: nonEmpty, pass: nonEmpty }).optional(),
  from: z.email(),
});

const mockSmsSettings = z.strictObject({
  from: z.string().regex(/^\+[1-9]\d{1,14}$/),
});

const mockPushSettings = z.strictObject({
  appId: nonEmpty,
});

/**
 * Keyed by provider_configs.type. A row whose type is not here cannot be used.
 *
 * A Map, not a plain object: looking up a stored type such as "constructor" or "toString" in an
 * object literal would find Object.prototype's function instead of "no such type".
 */
export const PROVIDER_TYPES: ReadonlyMap<string, ProviderType> = new Map([
  ['smtp', providerType(Channel.EMAIL, smtpSettings, (s) => new SmtpEmailProvider(s))],
  ['mock_sms', providerType(Channel.SMS, mockSmsSettings, (s) => new MockSmsProvider(s))],
  ['mock_push', providerType(Channel.PUSH, mockPushSettings, (s) => new MockPushProvider(s))],
]);
