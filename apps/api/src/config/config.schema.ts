import { z } from 'zod';

const NODE_ENVIRONMENTS = ['development', 'test', 'production'] as const;
const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
const DEFAULT_API_PORT = 3000;
const MAX_TCP_PORT = 65_535;

// Only the variables listed here are read; zod drops every other key in process.env.
const environmentSchema = z.object({
  // No default on purpose: the process must be told where it runs.
  NODE_ENV: z.enum(NODE_ENVIRONMENTS),
  API_PORT: z.coerce.number().int().min(1).max(MAX_TCP_PORT).default(DEFAULT_API_PORT),
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
});

export type NodeEnvironment = (typeof NODE_ENVIRONMENTS)[number];
export type LogLevel = (typeof LOG_LEVELS)[number];

export interface AppConfig {
  readonly nodeEnv: NodeEnvironment;
  readonly api: { readonly port: number };
  readonly log: { readonly level: LogLevel };
}

export type ConfigParseResult =
  | { readonly success: true; readonly config: AppConfig }
  | { readonly success: false; readonly issues: readonly string[] };

/**
 * Validates the environment once, at boot. Issues name the variable and the rule it broke,
 * never the value, so a mistyped secret cannot end up in the logs.
 */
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
      api: Object.freeze({ port: values.API_PORT }),
      log: Object.freeze({ level: values.LOG_LEVEL }),
    }),
  };
}
