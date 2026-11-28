import { describe, expect, it } from 'vitest';
import { parseConfig } from './config.schema.js';

describe('parseConfig', () => {
  it('applies defaults when only the required variable is set', () => {
    const result = parseConfig({ NODE_ENV: 'development' });

    expect(result).toEqual({
      success: true,
      config: { nodeEnv: 'development', api: { port: 3000 }, log: { level: 'info' } },
    });
  });

  it('coerces API_PORT from its string form', () => {
    const result = parseConfig({ NODE_ENV: 'production', API_PORT: '8081' });

    expect(result.success && result.config.api.port).toBe(8081);
  });

  it('returns a frozen config', () => {
    const result = parseConfig({ NODE_ENV: 'test' });

    expect(result.success && Object.isFrozen(result.config.api)).toBe(true);
  });

  it('reports a missing NODE_ENV by name', () => {
    const result = parseConfig({});

    expect(result.success).toBe(false);
    expect(!result.success && result.issues).toEqual([expect.stringMatching(/^NODE_ENV: /)]);
  });

  it.each(['abc', '0', '70000', '3000.5', ''])('rejects API_PORT=%j', (port) => {
    const result = parseConfig({ NODE_ENV: 'test', API_PORT: port });

    expect(!result.success && result.issues).toEqual([expect.stringMatching(/^API_PORT: /)]);
  });

  it('reports every invalid variable at once, not just the first', () => {
    const result = parseConfig({ API_PORT: 'abc', LOG_LEVEL: 'loud' });

    expect(!result.success && result.issues.length).toBe(3);
  });

  it('never echoes the rejected value in an issue', () => {
    const result = parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'super-secret-value' });

    expect(!result.success && result.issues.join('\n')).not.toContain('super-secret-value');
  });
});
