/**
 * API key authentication on /v1/* over real HTTP: a member creates a key in the console, a
 * "customer server" uses it. Real guard, real ApiKeyAuthenticator, in-memory storage.
 */
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestApp, TEST_CONFIG } from './test-app.js';

const PASSWORD = 'correct horse battery staple';
const API_CHALLENGE = 'Bearer realm="notifyx-api"';

interface CreatedKey {
  readonly id: string;
  readonly key: string;
}

describe('API key authentication (/v1/*)', () => {
  let app: INestApplication<App>;

  /** Signs up an organization; returns its ID and its member's session header. */
  async function signUp(organizationName: string, email: string) {
    const auth = (path: string) =>
      request(app.getHttpServer())
        .post(`/console/auth/${path}`)
        .set('Origin', TEST_CONFIG.dashboard.origin);
    const registered = await auth('register').send({ organizationName, email, password: PASSWORD });
    const login = await auth('login').send({ email, password: PASSWORD });
    return {
      organizationId: (registered.body as { organizationId: string }).organizationId,
      session: `Bearer ${(login.body as { accessToken: string }).accessToken}`,
    };
  }

  const createKey = async (session: string): Promise<CreatedKey> =>
    (
      await request(app.getHttpServer())
        .post('/console/api-keys')
        .set('Authorization', session)
        .send({ name: 'production server' })
    ).body as CreatedKey;

  const v1Me = (authorization?: string) => {
    const call = request(app.getHttpServer()).get('/v1/me');
    return authorization === undefined ? call : call.set('Authorization', authorization);
  };

  let acme: { organizationId: string; session: string };
  let globex: { organizationId: string; session: string };

  beforeAll(async () => {
    ({ app } = await createTestApp());
    acme = await signUp('Acme', 'wile@acme.example');
    globex = await signUp('Globex', 'hank@globex.example');
  });

  afterAll(async () => {
    await app.close();
  });

  it('accepts a key created in the console, as its own organization', async () => {
    const { id, key } = await createKey(acme.session);

    const response = await v1Me(`Bearer ${key}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ organizationId: acme.organizationId, apiKeyId: id });
  });

  it('takes the tenant from the key, so each organization’s key answers for itself', async () => {
    const acmeKey = await createKey(acme.session);
    const globexKey = await createKey(globex.session);

    const asAcme = (await v1Me(`Bearer ${acmeKey.key}`)).body as { organizationId: string };
    const asGlobex = (await v1Me(`Bearer ${globexKey.key}`)).body as { organizationId: string };

    expect(asAcme.organizationId).toBe(acme.organizationId);
    expect(asGlobex.organizationId).toBe(globex.organizationId);
  });

  it('answers 401 with the API challenge when no key is sent', async () => {
    const response = await v1Me();

    expect(response.status).toBe(401);
    expect(response.headers['www-authenticate']).toBe(API_CHALLENGE);
  });

  it('stops accepting a key the moment it is revoked', async () => {
    const { id, key } = await createKey(acme.session);
    expect((await v1Me(`Bearer ${key}`)).status).toBe(200);

    await request(app.getHttpServer())
      .delete(`/console/api-keys/${id}`)
      .set('Authorization', acme.session);

    expect((await v1Me(`Bearer ${key}`)).status).toBe(401);
  });

  it('keeps the two surfaces apart: a session cannot call /v1, a key cannot call /console', async () => {
    const { key } = await createKey(acme.session);

    const sessionOnV1 = await v1Me(acme.session);
    const keyOnConsole = await request(app.getHttpServer())
      .get('/console/me')
      .set('Authorization', `Bearer ${key}`);

    expect(sessionOnV1.status).toBe(401);
    expect(keyOnConsole.status).toBe(401);
  });

  it('shows the use as “last used” in the console', async () => {
    const { id, key } = await createKey(globex.session);

    await v1Me(`Bearer ${key}`);

    // The write is not awaited by the request, so give it a moment to land.
    await vi.waitFor(async () => {
      const list = await request(app.getHttpServer())
        .get('/console/api-keys')
        .set('Authorization', globex.session);
      const item = (list.body as { items: { id: string; lastUsedAt: string | null }[] }).items.find(
        (candidate) => candidate.id === id,
      );
      expect(item?.lastUsedAt).not.toBeNull();
    });
  });
});
