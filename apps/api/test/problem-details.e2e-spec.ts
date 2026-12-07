/**
 * The error contract through the real AppModule: the global filter is registered, applies to
 * framework errors (unknown route, unreadable body) as well as ours, and every error carries the
 * request ID. Which error becomes which problem is unit-tested in problem-details.filter.spec.ts.
 */
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TEST_CONFIG } from './test-app.js';

const PROBLEM_JSON = /^application\/problem\+json/;

describe('problem details (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    ({ app } = await createTestApp());
  });

  afterAll(async () => {
    await app.close();
  });

  it('answers an unknown route with a problem, not an HTML or framework body', async () => {
    const response = await request(app.getHttpServer()).get('/no/such/route');

    expect(response.status).toBe(404);
    expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
    expect(response.body).toEqual({
      type: 'about:blank',
      title: 'Not Found',
      status: 404,
      detail: 'No endpoint matches this method and path',
      code: 'route.not_found',
      requestId: response.headers['x-request-id'],
    });
  });

  it('carries the caller’s own request ID, so their logs and ours match', async () => {
    const response = await request(app.getHttpServer())
      .get('/no/such/route')
      .set('x-request-id', 'support-ticket-42');

    expect(response.body).toMatchObject({ requestId: 'support-ticket-42' });
  });

  it('answers a body that is not valid JSON with a 400 problem', async () => {
    const response = await request(app.getHttpServer())
      .post('/console/auth/login')
      .set('Origin', TEST_CONFIG.dashboard.origin)
      .set('Content-Type', 'application/json')
      .send('{"email": ');

    expect(response.status).toBe(400);
    expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
    expect(response.body).toMatchObject({ code: 'request.malformed' });
  });

  it('answers a body over the size limit with a 413 problem', async () => {
    // Express's JSON parser refuses bodies over 100 kB by default (plan 7.3: body size limits).
    const response = await request(app.getHttpServer())
      .post('/console/auth/login')
      .set('Origin', TEST_CONFIG.dashboard.origin)
      .send({ email: 'a@example.com', password: 'x'.repeat(200 * 1024) });

    expect(response.status).toBe(413);
    expect(response.body).toMatchObject({ code: 'request.too_large' });
  });

  it('keeps the WWW-Authenticate challenge on a 401 problem', async () => {
    const response = await request(app.getHttpServer()).get('/console/me');

    expect(response.status).toBe(401);
    expect(response.headers['www-authenticate']).toBe('Bearer realm="notifyx-console"');
    expect(response.body).toMatchObject({ code: 'auth.unauthenticated', status: 401 });
  });
});
