import { describe, expect, it } from 'vitest';
import { parseConfig } from './config.schema.js';

// Every required variable and nothing else; each test changes one thing.
const REQUIRED_ENV = {
  NODE_ENV: 'development',
  DATABASE_URL: 'postgresql://user:pass@127.0.0.1:5433/db',
  KAFKA_BROKERS: '127.0.0.1:9094',
} as const;

describe('parseConfig (worker)', () => {
  it('applies defaults when only the required variables are set', () => {
    expect(parseConfig(REQUIRED_ENV)).toEqual({
      success: true,
      config: {
        nodeEnv: 'development',
        log: { level: 'info' },
        database: { url: REQUIRED_ENV.DATABASE_URL },
        kafka: { brokers: ['127.0.0.1:9094'] },
        monitor: { intervalMs: 30_000 },
      },
    });
  });

  it.each(['NODE_ENV', 'DATABASE_URL', 'KAFKA_BROKERS'] as const)(
    'reports a missing %s by name',
    (name) => {
      const environment = Object.fromEntries(
        Object.entries(REQUIRED_ENV).filter(([key]) => key !== name),
      );

      const result = parseConfig(environment);

      expect(!result.success && result.issues).toEqual([expect.stringMatching(`^${name}: `)]);
    },
  );

  it('does not require the API-only variables', () => {
    // No API_PORT and no REDIS_URL: the worker uses neither, so it must not demand them.
    expect(parseConfig(REQUIRED_ENV).success).toBe(true);
  });

  it.each(['30', '999', '600001', 'abc'])('rejects WORKER_CHECK_INTERVAL_MS=%j', (interval) => {
    const result = parseConfig({ ...REQUIRED_ENV, WORKER_CHECK_INTERVAL_MS: interval });

    expect(!result.success && result.issues).toEqual([
      expect.stringMatching(/^WORKER_CHECK_INTERVAL_MS: /),
    ]);
  });

  it('never echoes a password from a rejected DATABASE_URL', () => {
    const result = parseConfig({ ...REQUIRED_ENV, DATABASE_URL: 'mysql://app:hunter2@db/app' });

    expect(result.success).toBe(false);
    expect(!result.success && result.issues.join('\n')).not.toContain('hunter2');
  });
});
