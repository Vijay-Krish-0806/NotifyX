/**
 * Configuration: the single place where the API reads its environment.
 *
 * Twelve-factor idea: anything that differs between environments (ports, URLs, log level,
 * secrets) comes from environment variables, never from the code. The same build then runs
 * in development, CI and production with different environments.
 *
 * Two problems this file solves:
 * 1. Every environment variable is a *string*. Naive conversions lie:
 *      Boolean('false')      -> true   (any non-empty string is truthy)
 *      Number('')            -> 0      (port 0 means "pick any free port")
 *      parseInt('3000abc')   -> 3000   (the typo is silently hidden)
 *    A schema states the rules once and rejects anything outside them.
 * 2. A bad value must stop the process at boot ("fail fast"), not crash it later in the middle
 *    of a live request. At boot, the deploy notices and the old version keeps serving; later,
 *    your users notice.
 *
 * Nothing else in the codebase reads process.env. Everyone else receives the typed AppConfig.
 */
import {
  databaseUrlSetting,
  kafkaBrokersSetting,
  providerConfigKeySetting,
  redisUrlSetting,
} from '@notifyx/infrastructure';
import { z } from 'zod';

// `as const` keeps these as literal types ('development' | 'test' | ...), not plain string[],
// so the derived types below and z.enum() know the exact allowed values.
const NODE_ENVIRONMENTS = ['development', 'test', 'production'] as const;
const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
const DEFAULT_API_PORT = 3000;
const MAX_TCP_PORT = 65_535;
// See SHUTDOWN_DRAIN_MS below. 5s fits inside Docker's default 10s stop timeout and
// Kubernetes' default 30s grace period, leaving time to finish requests and close clients.
const DEFAULT_SHUTDOWN_DRAIN_MS = 5_000;
const MAX_SHUTDOWN_DRAIN_MS = 60_000;
// HS256 is HMAC-SHA-256, and RFC 7518 section 3.2 requires its key to be at least as long as the
// hash: 256 bits = 32 bytes. jose 6.2.19 does NOT check this (it accepts a 1-byte secret), so we do.
const MIN_JWT_SECRET_BYTES = 32;
// 15 minutes: how long a stolen access token stays usable, since nothing can revoke it early.
const DEFAULT_ACCESS_TOKEN_TTL_SECONDS = 900;
const MIN_ACCESS_TOKEN_TTL_SECONDS = 60;
const MAX_ACCESS_TOKEN_TTL_SECONDS = 3_600;
// How long a member stays signed in without typing the password again, if they keep coming back.
const DEFAULT_REFRESH_TOKEN_TTL_DAYS = 30;
const MAX_REFRESH_TOKEN_TTL_DAYS = 90;

/**
 * A browser origin: scheme://host[:port], nothing else. The browser's Origin header never has a
 * path or a trailing slash, and CORS compares the two strings exactly, so
 * 'http://127.0.0.1:3001/' would silently block every request. Rejecting it here turns that
 * silent failure into a clear boot error.
 */
const originSetting = z.string().refine(isHttpOrigin, {
  error: 'Must be an origin like http://127.0.0.1:3001 (no path, no trailing slash)',
});

/**
 * One check instead of z.url() plus a refinement: zod runs refinements even after the URL check
 * has failed, which gave two messages for one mistake, and `new URL('*')` would have thrown
 * instead of reporting an issue. URL.canParse() first makes the check safe for any string.
 */
function isHttpOrigin(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === value;
}

/**
 * The rules for each variable. z.object() keeps only the keys listed here, so the hundreds of
 * unrelated variables in process.env (PATH, HOME, ...) are ignored rather than rejected.
 *
 * Default rule: give a default only when the value is safe in *every* environment (a port, a
 * log level). Anything that must be chosen per environment has no default, so forgetting it
 * stops the boot instead of silently using a development value in production.
 */
const environmentSchema = z.object({
  // Required on purpose: the process must be told where it runs.
  NODE_ENV: z.enum(NODE_ENVIRONMENTS),
  // z.coerce.number() turns the string '8081' into 8081. The checks after it reject 'abc'
  // (NaN), '' (0), '70000' (out of range) and '3000.5' (not an integer).
  API_PORT: z.coerce.number().int().min(1).max(MAX_TCP_PORT).default(DEFAULT_API_PORT),
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),

  // Connection strings are required with no default: a default would let a production
  // deploy with a missing variable quietly connect to a developer's local database.
  // DATABASE_URL contains the password, which is one more reason issues never echo values.
  // The rules live in @notifyx/infrastructure so the API and the worker apply the same ones.
  DATABASE_URL: databaseUrlSetting,
  REDIS_URL: redisUrlSetting,
  KAFKA_BROKERS: kafkaBrokersSetting,

  // The one browser origin allowed to call the API (see src/http/cors.ts). Required: the
  // dashboard's address differs per environment, and a wrong default would block it.
  DASHBOARD_ORIGIN: originSetting,

  // The key that signs and verifies console access tokens (gateway/session/access-tokens.ts).
  // Whoever holds it can mint a token for ANY member of ANY organization, so: required, no
  // default (a default would be a key everyone who read this repo knows), long enough to resist
  // guessing, and never logged (issues never echo values). Generate one with
  //   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
  // Bytes, not characters, because HMAC uses the UTF-8 bytes: 'é' is 2 bytes.
  JWT_SECRET: z
    .string()
    .refine((value) => Buffer.byteLength(value, 'utf8') >= MIN_JWT_SECRET_BYTES, {
      error: `Must be at least ${String(MIN_JWT_SECRET_BYTES)} bytes (256 bits) for HS256`,
    }),
  // Access tokens are checked without a database lookup, so they cannot be revoked: a stolen one
  // works until it expires. Short means less damage; too short means the dashboard refreshes
  // constantly. The upper bound stops a typo (36000) from making tokens live for 10 hours.
  ACCESS_TOKEN_TTL_SECONDS: z.coerce
    .number()
    .int()
    .min(MIN_ACCESS_TOKEN_TTL_SECONDS)
    .max(MAX_ACCESS_TOKEN_TTL_SECONDS)
    .default(DEFAULT_ACCESS_TOKEN_TTL_SECONDS),
  // Refresh tokens CAN be revoked (they are checked against the database), so they may live
  // long. Each refresh restarts the clock, so this is "days of inactivity before signing in
  // again". The cap bounds how long a forgotten, unrevoked token on a lost laptop stays usable.
  REFRESH_TOKEN_TTL_DAYS: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_REFRESH_TOKEN_TTL_DAYS)
    .default(DEFAULT_REFRESH_TOKEN_TTL_DAYS),

  // Decrypts tenants' provider credentials (SMTP passwords, SMS API keys) for each send. Required,
  // no default, for the same reasons as JWT_SECRET: a default would be a key everyone who read
  // this repo knows. The rules (base64 of exactly 32 bytes) live in @notifyx/infrastructure,
  // shared with the seed that encrypts with it.
  PROVIDER_CONFIG_KEY: providerConfigKeySetting,

  // How long the API keeps answering after SIGTERM while readiness already reports
  // "shutting down". Load balancers poll readiness, so they need a few seconds to notice and
  // stop sending traffic. Closing immediately would cut off requests still on their way.
  SHUTDOWN_DRAIN_MS: z.coerce
    .number()
    .int()
    .min(0)
    .max(MAX_SHUTDOWN_DRAIN_MS)
    .default(DEFAULT_SHUTDOWN_DRAIN_MS),
});

// Types derived from the lists above, so a new level or environment is added in one place.
export type NodeEnvironment = (typeof NODE_ENVIRONMENTS)[number];
export type LogLevel = (typeof LOG_LEVELS)[number];

/**
 * What the rest of the app sees: grouped, camelCase, read-only. Code asks for
 * `config.api.port` (a number, checked) instead of `process.env.API_PORT` (a string, unchecked).
 */
export interface AppConfig {
  readonly nodeEnv: NodeEnvironment;
  readonly api: { readonly port: number };
  readonly log: { readonly level: LogLevel };
  readonly database: { readonly url: string };
  readonly redis: { readonly url: string };
  readonly kafka: { readonly brokers: readonly string[] };
  readonly dashboard: { readonly origin: string };
  readonly shutdown: { readonly drainMs: number };
  readonly auth: {
    readonly jwtSecret: string;
    readonly accessTokenTtlSeconds: number;
    readonly refreshTokenTtlDays: number;
  };
  readonly providers: {
    /** The 32-byte AES-256 key for provider_configs. A secret: never log the config whole. */
    readonly configKey: Uint8Array;
  };
}

/**
 * Either a valid config or the list of problems. Returning a result instead of throwing lets
 * the caller (main.ts) decide how to report and exit, and lets tests check issues directly.
 */
export type ConfigParseResult =
  | { readonly success: true; readonly config: AppConfig }
  | { readonly success: false; readonly issues: readonly string[] };

/**
 * Validates the environment once, at boot.
 *
 * Issues are reported as "VARIABLE: rule that failed" and never include the value. If someone
 * pastes a password into the wrong variable, echoing it would copy the secret into the logs,
 * where far more people can read it than can read the secret store.
 *
 * All issues are reported together, not just the first, so one failed deploy shows every
 * problem instead of five deploys showing one each.
 */
export function parseConfig(environment: NodeJS.ProcessEnv): ConfigParseResult {
  // safeParse returns { success, data | error } instead of throwing.
  const result = environmentSchema.safeParse(environment);
  if (!result.success) {
    return {
      success: false,
      issues: result.error.issues.map(
        // issue.path is the key that failed, e.g. ['API_PORT']. map(String) because a path
        // segment may in general be a number or symbol, and join() needs strings.
        (issue) => `${issue.path.map(String).join('.')}: ${issue.message}`,
      ),
    };
  }

  const values = result.data;
  return {
    success: true,
    // Frozen so no code can change a setting at runtime by accident. Object.freeze is
    // shallow, so each nested object is frozen too.
    config: Object.freeze({
      nodeEnv: values.NODE_ENV,
      api: Object.freeze({ port: values.API_PORT }),
      log: Object.freeze({ level: values.LOG_LEVEL }),
      database: Object.freeze({ url: values.DATABASE_URL }),
      redis: Object.freeze({ url: values.REDIS_URL }),
      kafka: Object.freeze({ brokers: Object.freeze(values.KAFKA_BROKERS) }),
      dashboard: Object.freeze({ origin: values.DASHBOARD_ORIGIN }),
      shutdown: Object.freeze({ drainMs: values.SHUTDOWN_DRAIN_MS }),
      auth: Object.freeze({
        jwtSecret: values.JWT_SECRET,
        accessTokenTtlSeconds: values.ACCESS_TOKEN_TTL_SECONDS,
        refreshTokenTtlDays: values.REFRESH_TOKEN_TTL_DAYS,
      }),
      // The object is frozen, the key bytes are not: Object.freeze throws a TypeError on a
      // non-empty Uint8Array ("Cannot freeze array buffer views with elements").
      providers: Object.freeze({ configKey: values.PROVIDER_CONFIG_KEY }),
    }),
  };
}
