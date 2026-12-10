import { describe, expect, it } from 'vitest';
import { parseConfig } from './config.schema.js';

// The smallest environment that passes: every required variable, nothing else.
// Each test changes one thing, so a failure points at exactly one rule.
const REQUIRED_ENV = {
  NODE_ENV: 'development',
  DATABASE_URL: 'postgresql://user:pass@127.0.0.1:5433/db',
  REDIS_URL: 'redis://127.0.0.1:6379',
  KAFKA_BROKERS: '127.0.0.1:9094',
  DASHBOARD_ORIGIN: 'http://127.0.0.1:3001',
  JWT_SECRET: 'a-test-secret-of-at-least-32-bytes',
  // base64 of 32 bytes 0..31: a test-only key.
  PROVIDER_CONFIG_KEY: Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString('base64'),
} as const;

describe('parseConfig', () => {
  it('applies defaults when only the required variables are set', () => {
    const result = parseConfig(REQUIRED_ENV);

    expect(result).toEqual({
      success: true,
      config: {
        nodeEnv: 'development',
        api: { port: 3000 },
        log: { level: 'info' },
        database: { url: REQUIRED_ENV.DATABASE_URL },
        redis: { url: REQUIRED_ENV.REDIS_URL },
        kafka: { brokers: ['127.0.0.1:9094'] },
        dashboard: { origin: 'http://127.0.0.1:3001' },
        shutdown: { drainMs: 5000 },
        auth: {
          jwtSecret: REQUIRED_ENV.JWT_SECRET,
          accessTokenTtlSeconds: 900,
          refreshTokenTtlDays: 30,
        },
        providers: {
          configKey: new Uint8Array(Buffer.from(REQUIRED_ENV.PROVIDER_CONFIG_KEY, 'base64')),
        },
      },
    });
  });

  it('coerces API_PORT from its string form', () => {
    const result = parseConfig({ ...REQUIRED_ENV, API_PORT: '8081' });

    expect(result.success && result.config.api.port).toBe(8081);
  });

  it('returns a deeply frozen config', () => {
    const result = parseConfig(REQUIRED_ENV);

    expect(result.success && Object.isFrozen(result.config.api)).toBe(true);
    expect(result.success && Object.isFrozen(result.config.kafka.brokers)).toBe(true);
  });

  it.each([
    'NODE_ENV',
    'DATABASE_URL',
    'REDIS_URL',
    'KAFKA_BROKERS',
    'DASHBOARD_ORIGIN',
    'JWT_SECRET',
    'PROVIDER_CONFIG_KEY',
  ] as const)('reports a missing %s by name', (name) => {
    // Copy every variable except `name`.
    const environment = Object.fromEntries(
      Object.entries(REQUIRED_ENV).filter(([key]) => key !== name),
    );

    const result = parseConfig(environment);

    expect(!result.success && result.issues).toEqual([expect.stringMatching(`^${name}: `)]);
  });

  it.each(['abc', '0', '70000', '3000.5', ''])('rejects API_PORT=%j', (port) => {
    const result = parseConfig({ ...REQUIRED_ENV, API_PORT: port });

    expect(!result.success && result.issues).toEqual([expect.stringMatching(/^API_PORT: /)]);
  });

  it.each([
    ['DATABASE_URL', 'mysql://user:pass@127.0.0.1/db'],
    ['DATABASE_URL', 'not a url'],
    ['REDIS_URL', 'http://127.0.0.1:6379'],
  ])('rejects %s with the wrong scheme or shape', (name, value) => {
    const result = parseConfig({ ...REQUIRED_ENV, [name]: value });

    expect(!result.success && result.issues).toEqual([expect.stringMatching(`^${name}: `)]);
  });

  it('splits KAFKA_BROKERS on commas and trims spaces', () => {
    const result = parseConfig({ ...REQUIRED_ENV, KAFKA_BROKERS: 'kafka-1:9092, kafka-2:9092' });

    expect(result.success && result.config.kafka.brokers).toEqual(['kafka-1:9092', 'kafka-2:9092']);
  });

  it.each(['', 'kafka', 'kafka:', 'kafka:9092,', 'kafka 1:9092'])(
    'rejects KAFKA_BROKERS=%j',
    (brokers) => {
      const result = parseConfig({ ...REQUIRED_ENV, KAFKA_BROKERS: brokers });

      expect(!result.success && result.issues.join('\n')).toMatch(/^KAFKA_BROKERS/);
    },
  );

  it.each(['http://127.0.0.1:3001/', 'http://127.0.0.1:3001/status', 'ftp://127.0.0.1:3001', '*'])(
    'rejects DASHBOARD_ORIGIN=%j (must be a bare origin)',
    (origin) => {
      const result = parseConfig({ ...REQUIRED_ENV, DASHBOARD_ORIGIN: origin });

      expect(!result.success && result.issues).toEqual([
        expect.stringMatching(/^DASHBOARD_ORIGIN: /),
      ]);
    },
  );

  it('rejects a JWT_SECRET shorter than 32 bytes, without echoing it', () => {
    const result = parseConfig({ ...REQUIRED_ENV, JWT_SECRET: 'thirty-one-bytes-is-one-too-few' });

    expect(!result.success && result.issues).toEqual([expect.stringMatching(/^JWT_SECRET: /)]);
    expect(!result.success && result.issues.join('\n')).not.toContain('one-too-few');
  });

  it('counts JWT_SECRET in bytes: 16 two-byte characters are long enough', () => {
    const result = parseConfig({ ...REQUIRED_ENV, JWT_SECRET: 'é'.repeat(16) });

    expect(result.success).toBe(true);
  });

  it.each(['59', '3601', '900.5'])('rejects ACCESS_TOKEN_TTL_SECONDS=%j', (ttl) => {
    const result = parseConfig({ ...REQUIRED_ENV, ACCESS_TOKEN_TTL_SECONDS: ttl });

    expect(!result.success && result.issues).toEqual([
      expect.stringMatching(/^ACCESS_TOKEN_TTL_SECONDS: /),
    ]);
  });

  it.each(['0', '91', '1.5'])('rejects REFRESH_TOKEN_TTL_DAYS=%j', (days) => {
    const result = parseConfig({ ...REQUIRED_ENV, REFRESH_TOKEN_TTL_DAYS: days });

    expect(!result.success && result.issues).toEqual([
      expect.stringMatching(/^REFRESH_TOKEN_TTL_DAYS: /),
    ]);
  });

  it('reports every invalid variable at once, not just the first', () => {
    const result = parseConfig({ API_PORT: 'abc', LOG_LEVEL: 'loud' });

    // NODE_ENV, DATABASE_URL, REDIS_URL, KAFKA_BROKERS, DASHBOARD_ORIGIN, JWT_SECRET and
    // PROVIDER_CONFIG_KEY missing; API_PORT and LOG_LEVEL invalid.
    expect(!result.success && result.issues.length).toBe(9);
  });

  it('never echoes the rejected value in an issue', () => {
    const result = parseConfig({ ...REQUIRED_ENV, LOG_LEVEL: 'super-secret-value' });

    expect(!result.success && result.issues.join('\n')).not.toContain('super-secret-value');
  });

  it('rejects a PROVIDER_CONFIG_KEY that is not 32 bytes, without echoing it', () => {
    const shortKey = Buffer.alloc(16, 7).toString('base64');

    const result = parseConfig({ ...REQUIRED_ENV, PROVIDER_CONFIG_KEY: shortKey });

    expect(!result.success && result.issues).toEqual([
      expect.stringMatching(/^PROVIDER_CONFIG_KEY: /),
    ]);
    expect(!result.success && result.issues.join('\n')).not.toContain(shortKey);
  });

  it('never echoes a password from a rejected DATABASE_URL', () => {
    const result = parseConfig({ ...REQUIRED_ENV, DATABASE_URL: 'mysql://app:hunter2@db/app' });

    expect(result.success).toBe(false);
    expect(!result.success && result.issues.join('\n')).not.toContain('hunter2');
  });
});
