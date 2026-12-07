/**
 * The dashboard's API keys endpoints over real HTTP: real guard, real sessions, in-memory
 * storage. Two tenants throughout, because the most important property is that neither can
 * see or touch the other's keys.
 */
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { InMemoryUnitOfWork } from './fakes/in-memory-unit-of-work.js';
import { createTestApp, TEST_CONFIG } from './test-app.js';

const PASSWORD = 'correct horse battery staple';
const KEY = /^nx_live_[0-9A-Za-z]{12}_[0-9A-Za-z]{49}$/;

interface KeyView {
  readonly id: string;
  readonly name: string;
  readonly keyPrefix: string;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
  readonly revokedAt: string | null;
  readonly key?: string;
}

describe('/console/api-keys', () => {
  let app: INestApplication<App>;
  let unitOfWork: InMemoryUnitOfWork;
  let acme: string;
  let globex: string;

  /** Signs up an organization and returns its member's access token. */
  async function signUp(organizationName: string, email: string): Promise<string> {
    const auth = (path: string) =>
      request(app.getHttpServer())
        .post(`/console/auth/${path}`)
        .set('Origin', TEST_CONFIG.dashboard.origin);
    await auth('register').send({ organizationName, email, password: PASSWORD });
    const login = await auth('login').send({ email, password: PASSWORD });
    return `Bearer ${(login.body as { accessToken: string }).accessToken}`;
  }

  beforeAll(async () => {
    ({ app, unitOfWork } = await createTestApp());
    acme = await signUp('Acme', 'wile@acme.example');
    globex = await signUp('Globex', 'hank@globex.example');
  });

  afterAll(async () => {
    await app.close();
  });

  const create = (session: string, body: object) =>
    request(app.getHttpServer()).post('/console/api-keys').set('Authorization', session).send(body);
  const list = async (session: string): Promise<KeyView[]> => {
    const response = await request(app.getHttpServer())
      .get('/console/api-keys')
      .set('Authorization', session);
    return (response.body as { items: KeyView[] }).items;
  };
  const revoke = (session: string, id: string) =>
    request(app.getHttpServer()).delete(`/console/api-keys/${id}`).set('Authorization', session);

  describe('POST', () => {
    it('creates a key and shows the full key exactly once, in this response', async () => {
      const response = await create(acme, { name: '  production server  ' });

      const body = response.body as KeyView;
      expect(response.status).toBe(201);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(body.key).toMatch(KEY);
      expect(body.key?.startsWith(`${body.keyPrefix}_`)).toBe(true);
      expect(body).toMatchObject({ name: 'production server', lastUsedAt: null, revokedAt: null });
    });

    it('stores only the hash: the full key is nowhere in storage', async () => {
      const { key } = (await create(acme, { name: 'storage check' })).body as KeyView;

      expect(JSON.stringify([...unitOfWork.apiKeys.values()])).not.toContain(key);
    });

    it('rejects an empty name, naming the field', async () => {
      const response = await create(acme, { name: '   ' });

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({
        code: 'request.invalid_body',
        errors: [{ pointer: '#/name' }],
      });
    });

    it('requires a signed-in member', async () => {
      const response = await request(app.getHttpServer())
        .post('/console/api-keys')
        .send({ name: 'anonymous' });

      expect(response.status).toBe(401);
    });
  });

  describe('GET', () => {
    it('lists the tenant’s keys newest first, by prefix only: never the key or its hash', async () => {
      const first = (await create(globex, { name: 'first' })).body as KeyView;
      const second = (await create(globex, { name: 'second' })).body as KeyView;

      const items = await list(globex);

      expect(items.map((item) => item.id)).toEqual(expect.arrayContaining([first.id, second.id]));
      // Two keys can share a millisecond, so check the order by time rather than by which ID
      // comes first (the exact order is proven with fixed timestamps in the integration test).
      const times = items.map((item) => Date.parse(item.createdAt));
      expect(times).toEqual([...times].sort((a, b) => b - a));
      expect(Object.keys(items[0] ?? {}).sort()).toEqual(
        ['createdAt', 'id', 'keyPrefix', 'lastUsedAt', 'name', 'revokedAt'].sort(),
      );
    });

    it('never includes another tenant’s keys', async () => {
      const acmeKey = (await create(acme, { name: 'acme only' })).body as KeyView;

      const globexItems = await list(globex);

      expect(globexItems.map((item) => item.id)).not.toContain(acmeKey.id);
    });
  });

  describe('DELETE /:id', () => {
    it('revokes the key: 204, and the list shows when', async () => {
      const { id } = (await create(acme, { name: 'to revoke' })).body as KeyView;

      const response = await revoke(acme, id);

      const listed = (await list(acme)).find((item) => item.id === id);
      expect(response.status).toBe(204);
      expect(listed?.revokedAt).not.toBeNull();
    });

    it('answers 204 again for a key already revoked, keeping the first time', async () => {
      const { id } = (await create(acme, { name: 'revoke twice' })).body as KeyView;
      await revoke(acme, id);
      const firstTime = (await list(acme)).find((item) => item.id === id)?.revokedAt;

      const again = await revoke(acme, id);

      expect(again.status).toBe(204);
      expect((await list(acme)).find((item) => item.id === id)?.revokedAt).toBe(firstTime);
    });

    it('answers 404 for another tenant’s key and leaves it working', async () => {
      const { id } = (await create(globex, { name: 'globex production' })).body as KeyView;

      const response = await revoke(acme, id);

      expect(response.status).toBe(404);
      expect((await list(globex)).find((item) => item.id === id)?.revokedAt).toBeNull();
    });

    it.each([
      ['an unknown ID', '0193a0b0-0000-7000-8000-000000000999'],
      ['a malformed ID', 'not-a-uuid'],
    ])('answers 404 for %s', async (_case, id) => {
      const response = await revoke(acme, id);

      expect(response.status).toBe(404);
    });
  });
});
