/**
 * The worker's configuration: the single place where the worker reads its environment.
 *
 * Same approach as apps/api (see its config.schema.ts for the full reasoning): validate once
 * at boot, fail fast, never echo values, hand the rest of the code a typed, frozen object.
 *
 * The worker has its OWN schema rather than sharing the API's, because the two processes need
 * different variables: no HTTP port here, and no Redis until M7. Asking the worker to require
 * API_PORT or REDIS_URL would force operators to set values the process never uses. The rules
 * for the shared variables (DATABASE_URL, KAFKA_BROKERS) come from @notifyx/infrastructure,
 * so both apps accept exactly the same values.
 */
import { databaseUrlSetting, kafkaBrokersSetting } from '@notifyx/infrastructure';
import { z } from 'zod';

const NODE_ENVIRONMENTS = ['development', 'test', 'production'] as const;
const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
const DEFAULT_CHECK_INTERVAL_MS = 30_000;
// A floor so a typo like "30" (milliseconds, not seconds) cannot make the worker hammer
// Postgres and Kafka 33 times a second.
const MIN_CHECK_INTERVAL_MS = 1_000;
const MAX_CHECK_INTERVAL_MS = 600_000;

const environmentSchema = z.object({
  NODE_ENV: z.enum(NODE_ENVIRONMENTS),
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  DATABASE_URL: databaseUrlSetting,
  KAFKA_BROKERS: kafkaBrokersSetting,
  // How often the dependency monitor checks Postgres and Kafka (see dependency-monitor.ts).
  WORKER_CHECK_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(MIN_CHECK_INTERVAL_MS)
    .max(MAX_CHECK_INTERVAL_MS)
    .default(DEFAULT_CHECK_INTERVAL_MS),
});

export type NodeEnvironment = (typeof NODE_ENVIRONMENTS)[number];
export type LogLevel = (typeof LOG_LEVELS)[number];

export interface WorkerConfig {
  readonly nodeEnv: NodeEnvironment;
  readonly log: { readonly level: LogLevel };
  readonly database: { readonly url: string };
  readonly kafka: { readonly brokers: readonly string[] };
  readonly monitor: { readonly intervalMs: number };
}

export type ConfigParseResult =
  | { readonly success: true; readonly config: WorkerConfig }
  | { readonly success: false; readonly issues: readonly string[] };

/** Validates the environment once, at boot. Issues name the variable, never the value. */
export function parseConfig(environment: NodeJS.ProcessEnv): ConfigParseResult {
  const result = environmentSchema.safeParse(environment);
  if (!result.success) {
    return {
      success: false,
      issues: result.error.issues.map(
        (issue) => `${issue.path.map(String).join('.')}: ${issue.message}`,
      ),
    };
  }

  const values = result.data;
  return {
    success: true,
    config: Object.freeze({
      nodeEnv: values.NODE_ENV,
      log: Object.freeze({ level: values.LOG_LEVEL }),
      database: Object.freeze({ url: values.DATABASE_URL }),
      kafka: Object.freeze({ brokers: Object.freeze(values.KAFKA_BROKERS) }),
      monitor: Object.freeze({ intervalMs: values.WORKER_CHECK_INTERVAL_MS }),
    }),
  };
}
