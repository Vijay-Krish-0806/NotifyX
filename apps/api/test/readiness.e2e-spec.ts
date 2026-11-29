import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { READINESS_CHECK_TIMEOUT_MS } from '../src/health/dependency-checks.js';
import { createTestApp, type TestApp } from './test-app.js';

// An error like the ones real drivers throw: it names a host, a port and a user.
const DRIVER_ERROR = new Error(
  'connect ECONNREFUSED 10.0.3.7:5432; password authentication failed for user "notifyx"',
);
const down = (): Promise<void> => Promise.reject(DRIVER_ERROR);
const up = (): Promise<void> => Promise.resolve();
// Never settles, like a host that silently drops packets.
const hangs = (): Promise<void> => new Promise<void>(() => undefined);

describe('GET /health/ready', () => {
  let testApp: TestApp;

  beforeAll(async () => {
    testApp = await createTestApp();
  });

  afterAll(async () => {
    await testApp.app.close();
  });

  beforeEach(() => {
    testApp.postgres.ping = up;
    testApp.redis.ping = up;
    testApp.kafka.ping = up;
  });

  const getReady = () => request(testApp.app.getHttpServer()).get('/health/ready');

  it('answers 200 "ok" when every dependency is up', async () => {
    const response = await getReady();

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      status: 'ok',
      details: {
        postgres: { status: 'up' },
        redis: { status: 'up' },
        kafka: { status: 'up' },
      },
    });
  });

  it.each(['postgres', 'redis'] as const)(
    'answers 503 when %s (critical) is down',
    async (name) => {
      testApp[name].ping = down;

      const response = await getReady();

      expect(response.status).toBe(503);
      expect(response.body).toMatchObject({
        status: 'error',
        error: { [name]: { status: 'down', message: 'unreachable' } },
      });
    },
  );

  it('answers 200 "degraded" when only Kafka (reported, not critical) is down', async () => {
    testApp.kafka.ping = down;

    const response = await getReady();

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      status: 'degraded',
      details: { kafka: { status: 'degraded', message: 'unreachable' } },
    });
  });

  it('never exposes the raw driver error, host or user', async () => {
    testApp.postgres.ping = down;
    testApp.kafka.ping = down;

    const response = await getReady();

    expect(response.text).not.toContain('10.0.3.7');
    expect(response.text).not.toContain('ECONNREFUSED');
    expect(response.text).not.toContain('notifyx');
  });

  it('reports a hanging dependency as down after the check timeout', async () => {
    testApp.redis.ping = hangs;
    const startedAt = performance.now();

    const response = await getReady();

    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({ error: { redis: { status: 'down' } } });
    // Bounded: the endpoint answers soon after the timeout instead of hanging with the check.
    expect(performance.now() - startedAt).toBeLessThan(READINESS_CHECK_TIMEOUT_MS * 3);
  });

  it('tells caches not to store the answer', async () => {
    const response = await getReady();

    expect(response.headers['cache-control']).toContain('no-store');
  });
});
