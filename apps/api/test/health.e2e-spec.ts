import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REQUEST_ID_HEADER } from '../src/logging/logger-params.js';
import { createTestApp } from './test-app.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('GET /health/live', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    ({ app } = await createTestApp());
  });

  afterAll(async () => {
    await app.close();
  });

  it('answers 200 with status ok', async () => {
    const response = await request(app.getHttpServer()).get('/health/live');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
  });

  it('generates a request id when the caller sends none', async () => {
    const response = await request(app.getHttpServer()).get('/health/live');

    expect(response.headers[REQUEST_ID_HEADER]).toMatch(UUID_PATTERN);
  });

  it('reuses a safe caller-supplied request id', async () => {
    const response = await request(app.getHttpServer())
      .get('/health/live')
      .set(REQUEST_ID_HEADER, 'trace-abc-123');

    expect(response.headers[REQUEST_ID_HEADER]).toBe('trace-abc-123');
  });

  it.each(['has spaces in it', '"quoted"', 'a'.repeat(129)])(
    'replaces an unsafe caller-supplied request id %#',
    async (unsafeId) => {
      const response = await request(app.getHttpServer())
        .get('/health/live')
        .set(REQUEST_ID_HEADER, unsafeId);

      expect(response.headers[REQUEST_ID_HEADER]).toMatch(UUID_PATTERN);
    },
  );
});
