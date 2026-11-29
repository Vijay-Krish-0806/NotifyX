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
import { databaseUrlSetting, kafkaBrokersSetting, redisUrlSetting } from '@notifyx/infrastructure';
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
    }),
  };
}
