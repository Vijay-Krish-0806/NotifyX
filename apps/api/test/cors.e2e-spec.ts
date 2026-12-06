/**
 * CORS behaviour as a browser would see it. supertest is not a browser (it ignores CORS), so
 * these tests check the headers a browser would act on: does the response let the page read it?
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TEST_CONFIG, type TestApp } from './test-app.js';

const DASHBOARD = TEST_CONFIG.dashboard.origin;
const OTHER_SITE = 'https://evil.example';

describe('CORS', () => {
  let testApp: TestApp;

  beforeAll(async () => {
    testApp = await createTestApp();
  });

  afterAll(async () => {
    await testApp.app.close();
  });

  const server = () => testApp.app.getHttpServer();

  it('lets the dashboard origin read responses', async () => {
    const response = await request(server()).get('/health/live').set('Origin', DASHBOARD);

    expect(response.headers['access-control-allow-origin']).toBe(DASHBOARD);
  });

  it('lets the dashboard read the request ID header', async () => {
    const response = await request(server()).get('/health/live').set('Origin', DASHBOARD);

    expect(response.headers['access-control-expose-headers']).toContain('x-request-id');
  });

  it('gives no permission to any other origin', async () => {
    const response = await request(server()).get('/health/live').set('Origin', OTHER_SITE);

    // The server still answers (CORS is not access control), but without this header the
    // browser refuses to hand the response to the other site's script.
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('includes CORS headers on a 503, so the dashboard can show which dependency is down', async () => {
    testApp.redis.ping = () => Promise.reject(new Error('down'));

    const response = await request(server()).get('/health/ready').set('Origin', DASHBOARD);

    expect(response.status).toBe(503);
    expect(response.headers['access-control-allow-origin']).toBe(DASHBOARD);
    testApp.redis.ping = () => Promise.resolve();
  });

  it('answers a preflight from the dashboard and lets the browser cache it', async () => {
    const response = await request(server())
      .options('/health/ready')
      .set('Origin', DASHBOARD)
      .set('Access-Control-Request-Method', 'GET')
      .set('Access-Control-Request-Headers', 'x-request-id');

    expect(response.status).toBe(204);
    expect(response.headers['access-control-allow-origin']).toBe(DASHBOARD);
    expect(response.headers['access-control-max-age']).toBe('600');
  });

  it('lets the dashboard send and receive the refresh cookie (credentials)', async () => {
    const response = await request(server())
      .options('/console/auth/refresh')
      .set('Origin', DASHBOARD)
      .set('Access-Control-Request-Method', 'POST');

    expect(response.headers['access-control-allow-credentials']).toBe('true');
    // Credentials are only ever paired with the exact origin, never '*'.
    expect(response.headers['access-control-allow-origin']).toBe(DASHBOARD);
  });
});
