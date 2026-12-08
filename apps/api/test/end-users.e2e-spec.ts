/**
 * /v1/end-users over real HTTP: the real controller, service, guard, validation and error filter,
 * with in-memory storage. What the SQL does (the atomic upsert, the foreign key behind 409, the
 * tenant filter) is proven against Postgres in the repository's integration tests and the tenant
 * isolation suite.
 */
import type { INestApplication } from '@nestjs/common';
import { toEndUserId } from '@notifyx/core';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { InMemoryUnitOfWork } from './fakes/in-memory-unit-of-work.js';
import { createTestApp, TEST_CONFIG } from './test-app.js';

const PASSWORD = 'correct horse battery staple';
const PROBLEM_JSON = /^application\/problem\+json/;

const RAVI = {
  email: 'Ravi@Acme.example',
  phone: '+919876543210',
  locale: 'en-in',
  timezone: 'Asia/Kolkata',
};

describe('/v1/end-users', () => {
  let app: INestApplication<App>;
  let storage: InMemoryUnitOfWork;
  let apiKey: string;
  let session: string;

  const http = () => request(app.getHttpServer());
  const put = (externalId: string, body: unknown) =>
    http()
      .put(`/v1/end-users/${externalId}`)
      .set('Authorization', apiKey)
      .send(body as object);
  const get = (externalId: string) =>
    http().get(`/v1/end-users/${externalId}`).set('Authorization', apiKey);
  const remove = (externalId: string) =>
    http().delete(`/v1/end-users/${externalId}`).set('Authorization', apiKey);

  beforeAll(async () => {
    ({ app, unitOfWork: storage } = await createTestApp());
    const auth = (path: string) =>
      http().post(`/console/auth/${path}`).set('Origin', TEST_CONFIG.dashboard.origin);
    await auth('register').send({
      organizationName: 'Acme',
      email: 'wile@acme.example',
      password: PASSWORD,
    });
    const login = await auth('login').send({ email: 'wile@acme.example', password: PASSWORD });
    session = `Bearer ${(login.body as { accessToken: string }).accessToken}`;
    const created = await http()
      .post('/console/api-keys')
      .set('Authorization', session)
      .send({ name: 'Acme server' });
    apiKey = `Bearer ${(created.body as { key: string }).key}`;
  });

  afterAll(async () => {
    await app.close();
  });

  describe('PUT', () => {
    it('creates an end user it has not seen: 201, a Location, and the stored values', async () => {
      const response = await put('user-100', RAVI);

      expect(response.status).toBe(201);
      expect(response.headers.location).toBe('/v1/end-users/user-100');
      expect(response.body).toEqual({
        externalId: 'user-100',
        // Normalized on the way in: email lowercased, locale canonical, timezone as sent.
        email: 'ravi@acme.example',
        phone: '+919876543210',
        locale: 'en-IN',
        timezone: 'Asia/Kolkata',
        createdAt: expect.any(String) as unknown,
      });
      // Our own UUID never leaves the server.
      expect(response.body).not.toHaveProperty('id');
    });

    it('replaces an existing end user: 200, fields left out become null, createdAt kept', async () => {
      const first = await put('user-101', RAVI);

      const second = await put('user-101', { email: 'ravi.new@acme.example' });

      expect(second.status).toBe(200);
      expect(second.headers.location).toBeUndefined();
      expect(second.body).toEqual({
        externalId: 'user-101',
        email: 'ravi.new@acme.example',
        phone: null,
        locale: null,
        timezone: null,
        createdAt: (first.body as { createdAt: string }).createdAt,
      });
    });

    it('is idempotent: the same body twice leaves the same end user', async () => {
      const first = await put('user-102', RAVI);
      const again = await put('user-102', RAVI);

      expect(again.status).toBe(200);
      expect(again.body).toEqual(first.body);
    });

    it('accepts an empty body: an end user known only by ID', async () => {
      const response = await put('user-103', {});

      expect(response.status).toBe(201);
      expect(response.body).toMatchObject({ email: null, phone: null, locale: null });
    });

    it('rejects invalid fields with a pointer to each, and stores nothing', async () => {
      const response = await put('user-104', { email: 'not-an-email', phone: '98765 43210' });

      expect(response.status).toBe(400);
      expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
      expect(response.body).toMatchObject({ code: 'request.invalid_body' });
      const pointers = (response.body as { errors: { pointer: string }[] }).errors.map(
        (error) => error.pointer,
      );
      expect(pointers.sort()).toEqual(['#/email', '#/phone']);
      expect((await get('user-104')).status).toBe(404);
    });

    it('rejects an unknown field instead of dropping it (a typo would wipe the real field)', async () => {
      const response = await put('user-105', { emial: 'ravi@acme.example' });

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({
        code: 'request.invalid_body',
        errors: [{ pointer: '#/emial', detail: 'Unknown field' }],
      });
    });

    it('refuses an externalId outside the allowed characters', async () => {
      // "user 106", URL-encoded: Express decodes it, the pattern refuses the space.
      const response = await put('user%20106', RAVI);

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ code: 'end_user.invalid_external_id' });
    });

    it('accepts an email address as the externalId', async () => {
      const response = await put('ravi@acme.example', RAVI);

      expect(response.status).toBe(201);
      expect(response.body).toMatchObject({ externalId: 'ravi@acme.example' });
    });
  });

  describe('GET', () => {
    it('returns a stored end user', async () => {
      const created = await put('user-200', RAVI);

      const response = await get('user-200');

      expect(response.status).toBe(200);
      expect(response.body).toEqual(created.body);
    });

    it('answers 404 end_user.not_found for an unknown or impossible ID', async () => {
      for (const externalId of ['nobody', 'bad%20id']) {
        const response = await get(externalId);
        expect(response.status).toBe(404);
        expect(response.body).toMatchObject({ code: 'end_user.not_found' });
      }
    });
  });

  describe('DELETE', () => {
    it('deletes an end user: 204, then 404', async () => {
      await put('user-300', RAVI);

      const response = await remove('user-300');

      expect(response.status).toBe(204);
      expect((await get('user-300')).status).toBe(404);
    });

    it('answers 404 for an unknown ID', async () => {
      const response = await remove('nobody');

      expect(response.status).toBe(404);
      expect(response.body).toMatchObject({ code: 'end_user.not_found' });
    });

    it('answers 409 end_user.has_notifications, and keeps the end user', async () => {
      const created = await put('user-301', RAVI);
      const stored = [...storage.endUsers.values()].find((u) => u.externalId === 'user-301');
      storage.endUsersWithNotifications.add(toEndUserId(stored?.id ?? ''));

      const response = await remove('user-301');

      expect(response.status).toBe(409);
      expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
      expect(response.body).toMatchObject({ code: 'end_user.has_notifications' });
      expect((await get('user-301')).body).toEqual(created.body);
    });
  });

  describe('authentication', () => {
    it('answers 401 without an API key', async () => {
      const response = await http().get('/v1/end-users/user-100');

      expect(response.status).toBe(401);
    });

    it('does not accept a console session: /v1 is for API keys only', async () => {
      const response = await http().get('/v1/end-users/user-100').set('Authorization', session);

      expect(response.status).toBe(401);
    });
  });
});
