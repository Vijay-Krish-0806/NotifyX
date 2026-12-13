/**
 * TENANT ISOLATION: one organization can never read or change another's data, through any route.
 *
 * Why this suite exists: in a multi-tenant system, every query must say "and organization_id =
 * the caller's". Forget it once, in one repository method, and Tenant A can read Tenant B's data
 * by sending B's IDs. Nothing else fails when that happens: types check, features work, and each
 * tenant's own tests pass. Only a test that plays an attacker finds it.
 *
 * How it is built:
 * 1. The REAL app on a REAL Postgres (the production Prisma queries), because the leak we fear is
 *    a missing WHERE in SQL, which the in-memory fakes of the e2e tests cannot show.
 * 2. Two tenants, Acme and Globex, each signed up through the API with a member, a session and an
 *    API key. Acme then attacks with Globex's REAL IDs: the strongest version of "guessing".
 * 3. A ROUTE INVENTORY: the first test reads the routes the server really registered and demands
 *    that each one appears in ROUTES below, either with an isolation case or marked exempt with a
 *    reason. A new endpoint (M4 adds many) cannot ship until someone writes its case here.
 *
 * What "cannot reach" looks like: 404, exactly as for an ID that does not exist (never 403,
 * which would confirm the ID is real and belongs to someone else), and the data unchanged.
 * Hard rule 4 is checked along the way: a request that NAMES another organization (query,
 * header, body) still acts on the caller's own.
 */
import type { INestApplication } from '@nestjs/common';
import { createTestDatabase } from '@notifyx/infrastructure/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPostgresTestApp, TEST_CONFIG } from './test-app.js';

const PASSWORD = 'correct horse battery staple';

/** One signed-up organization, as an attacker or a victim sees it. */
interface Tenant {
  readonly organizationId: string;
  readonly memberId: string;
  /** "Bearer <access token>" for /console routes. */
  readonly session: string;
  /** "Bearer nx_live_…" for /v1 routes. */
  readonly apiKey: string;
  readonly apiKeyId: string;
}

interface KeyView {
  readonly id: string;
  readonly revokedAt: string | null;
}

interface World {
  readonly http: () => ReturnType<typeof request>;
  readonly acme: Tenant;
  readonly globex: Tenant;
}

/** Every way a client might try to name a tenant. The API must ignore all of them. */
const spoof = (victim: Tenant) => ({
  query: { organizationId: victim.organizationId, organization_id: victim.organizationId },
  header: victim.organizationId,
});

type Route =
  | { readonly kind: 'tenant'; readonly isolation: (world: World) => Promise<void> }
  | { readonly kind: 'exempt'; readonly reason: string };

/**
 * Every route of the API, by "METHOD /path" as Express registered it. The inventory test fails
 * if a route is missing here (a new endpoint) or listed here but gone (a stale entry).
 */
const ROUTES: Record<string, Route> = {
  'GET /health/live': {
    kind: 'exempt',
    reason: 'No tenant data: says only that the process is running.',
  },
  'GET /health/ready': {
    kind: 'exempt',
    reason: 'No tenant data: says only whether Postgres, Redis and Kafka answer.',
  },
  'POST /console/auth/register': {
    kind: 'exempt',
    reason: 'Creates a NEW organization; reads and changes no existing tenant data.',
  },
  'POST /console/auth/login': {
    kind: 'exempt',
    reason:
      'The tenant follows from the email and password, never from input naming a tenant; ' +
      'wrong-password and unknown-email behaviour is in console-auth tests.',
  },
  'POST /console/auth/refresh': {
    kind: 'exempt',
    reason:
      'The refresh cookie belongs to one member of one tenant and is the only input; ' +
      'rotation and reuse detection are in console-auth tests.',
  },
  'POST /console/auth/logout': {
    kind: 'exempt',
    reason: 'Ends the token family named by the caller’s own cookie, nothing else.',
  },

  'GET /console/me': {
    kind: 'tenant',
    isolation: async ({ http, acme, globex }) => {
      const { query, header } = spoof(globex);
      const response = await http()
        .get('/console/me')
        .query(query)
        .set('X-Organization-Id', header)
        .set('Authorization', acme.session);

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({
        organizationId: acme.organizationId,
        memberId: acme.memberId,
      });
    },
  },

  'GET /console/api-keys': {
    kind: 'tenant',
    isolation: async ({ http, acme, globex }) => {
      const { query, header } = spoof(globex);
      const response = await http()
        .get('/console/api-keys')
        .query(query)
        .set('X-Organization-Id', header)
        .set('Authorization', acme.session);

      const ids = (response.body as { items: KeyView[] }).items.map((key) => key.id);
      expect(response.status).toBe(200);
      expect(ids).toContain(acme.apiKeyId);
      expect(ids).not.toContain(globex.apiKeyId);
    },
  },

  'POST /console/api-keys': {
    kind: 'tenant',
    isolation: async ({ http, acme, globex }) => {
      // The body names Globex's organization: the API must ignore it (zod drops unknown fields)
      // and create the key in the caller's own organization.
      const response = await http()
        .post('/console/api-keys')
        .set('Authorization', acme.session)
        .send({ name: 'planted in globex?', organizationId: globex.organizationId });
      const created = response.body as KeyView;

      expect(response.status).toBe(201);
      expect(await keyIds(http, acme)).toContain(created.id);
      expect(await keyIds(http, globex)).not.toContain(created.id);
    },
  },

  'DELETE /console/api-keys/:id': {
    kind: 'tenant',
    isolation: async ({ http, acme, globex }) => {
      const response = await http()
        .delete(`/console/api-keys/${globex.apiKeyId}`)
        .set('Authorization', acme.session);

      // 404, as for an ID that does not exist: Acme learns nothing about Globex's key.
      expect(response.status).toBe(404);
      // And the key still works: it was not revoked behind the 404.
      const stillWorks = await http().get('/v1/me').set('Authorization', globex.apiKey);
      expect(stillWorks.status).toBe(200);
    },
  },

  'GET /v1/me': {
    kind: 'tenant',
    isolation: async ({ http, acme, globex }) => {
      const { query, header } = spoof(globex);
      const response = await http()
        .get('/v1/me')
        .query(query)
        .set('X-Organization-Id', header)
        .set('Authorization', acme.apiKey);

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ organizationId: acme.organizationId });
    },
  },

  // End users are addressed by the CUSTOMER's ID, which is guessable ("user-1", an email), so
  // these cases do not even need to steal an ID: Acme simply uses the same one Globex uses.
  'PUT /v1/end-users/:externalId': {
    kind: 'tenant',
    isolation: async ({ http, acme, globex }) => {
      await putEndUser(http, globex, 'iso-put', 'hank@globex.example');
      const { query, header } = spoof(globex);

      const response = await http()
        .put('/v1/end-users/iso-put')
        .query(query)
        .set('X-Organization-Id', header)
        .set('Authorization', acme.apiKey)
        .send({ email: 'wile@acme.example' });

      // 201, not 200: Acme created its OWN "iso-put" instead of overwriting Globex's.
      expect(response.status).toBe(201);
      expect(await endUserEmail(http, globex, 'iso-put')).toBe('hank@globex.example');
      expect(await endUserEmail(http, acme, 'iso-put')).toBe('wile@acme.example');
    },
  },

  'GET /v1/end-users/:externalId': {
    kind: 'tenant',
    isolation: async ({ http, acme, globex }) => {
      await putEndUser(http, globex, 'iso-get', 'hank@globex.example');
      const { query, header } = spoof(globex);

      const response = await http()
        .get('/v1/end-users/iso-get')
        .query(query)
        .set('X-Organization-Id', header)
        .set('Authorization', acme.apiKey);

      expect(response.status).toBe(404);
      expect(response.body).not.toHaveProperty('email');
    },
  },

  'DELETE /v1/end-users/:externalId': {
    kind: 'tenant',
    isolation: async ({ http, acme, globex }) => {
      await putEndUser(http, globex, 'iso-delete', 'hank@globex.example');

      const response = await http()
        .delete('/v1/end-users/iso-delete')
        .set('Authorization', acme.apiKey);

      // 404, and Globex's end user is still there: it was not deleted behind the 404.
      expect(response.status).toBe(404);
      expect(await endUserEmail(http, globex, 'iso-delete')).toBe('hank@globex.example');
    },
  },

  // A send reads two tenant-owned things, the person (`to`) and the event's templates, so each
  // gets its own attempt: Globex's person with Acme's event, then Acme's person with Globex's
  // event. Each must be "not found", exactly as for a name that exists nowhere.
  'POST /v1/notifications': {
    kind: 'tenant',
    isolation: async ({ http, acme, globex }) => {
      await putEndUser(http, globex, 'iso-send-globex', 'hank@globex.example');
      await putEndUser(http, acme, 'iso-send-acme', 'wile@acme.example');
      await createTemplate(http, acme, 'iso-send-acme-event');
      await createTemplate(http, globex, 'iso-send-globex-event');
      const { query, header } = spoof(globex);
      const send = (body: object) =>
        http()
          .post('/v1/notifications')
          .query(query)
          .set('X-Organization-Id', header)
          .set('Authorization', acme.apiKey)
          .send(body);

      const toGlobexPerson = await send({
        to: 'iso-send-globex',
        event: 'iso-send-acme-event',
        payload: { name: 'Hank' },
      });
      const withGlobexEvent = await send({
        to: 'iso-send-acme',
        event: 'iso-send-globex-event',
        payload: { name: 'Wile' },
      });

      expect(toGlobexPerson.status).toBe(400);
      expect(toGlobexPerson.body).toMatchObject({ code: 'notification.unknown_recipient' });
      expect(withGlobexEvent.status).toBe(400);
      expect(withGlobexEvent.body).toMatchObject({ code: 'notification.no_templates' });
      // Nothing was stored for Globex: its person can still be deleted (no notification points
      // at them; one would make this a 409).
      const removal = await http()
        .delete('/v1/end-users/iso-send-globex')
        .set('Authorization', globex.apiKey);
      expect(removal.status).toBe(204);

      // Idempotency keys are per tenant: Globex used this key first, with another body. If the
      // key lookup forgot the organization, Acme would get 422 (fingerprints differ) or, worse,
      // Globex's notification replayed. Each tenant must get its own, fresh one.
      await putEndUser(http, globex, 'iso-send-globex-keyed', 'hank@globex.example');
      const sendWithKey = (tenant: Tenant, body: object) =>
        http()
          .post('/v1/notifications')
          .set('Authorization', tenant.apiKey)
          .set('Idempotency-Key', 'iso-shared-key')
          .send(body);
      const globexSend = await sendWithKey(globex, {
        to: 'iso-send-globex-keyed',
        event: 'iso-send-globex-event',
        payload: { name: 'Hank' },
      });
      const acmeSend = await sendWithKey(acme, {
        to: 'iso-send-acme',
        event: 'iso-send-acme-event',
        payload: { name: 'Wile' },
      });

      expect(globexSend.status).toBe(201);
      expect(acmeSend.status).toBe(201);
      expect(acmeSend.headers['idempotent-replayed']).toBeUndefined();
      expect((acmeSend.body as { id: string }).id).not.toBe((globexSend.body as { id: string }).id);
    },
  },

  // Templates are addressed by our UUID. Each case first gives Globex a template, then Acme
  // uses Globex's REAL id: the strongest form of guessing.
  'POST /console/templates': {
    kind: 'tenant',
    isolation: async ({ http, acme, globex }) => {
      const globexId = await createTemplate(http, globex, 'iso-create');
      const { query, header } = spoof(globex);

      // Same key and channel as Globex's. The body cannot name an organization at all (the
      // schema is strict: an unknown field is a 400), so the spoof goes in query and header.
      const response = await http()
        .post('/console/templates')
        .query(query)
        .set('X-Organization-Id', header)
        .set('Authorization', acme.session)
        .send(templateBody('iso-create'));

      // 201, not 409 template.already_exists: uniqueness is per organization, and the new
      // template is Acme's.
      expect(response.status).toBe(201);
      const acmeId = (response.body as { id: string }).id;
      expect(await templateIds(http, acme)).toContain(acmeId);
      expect(await templateIds(http, globex)).not.toContain(acmeId);
      expect(await templateIds(http, globex)).toContain(globexId);
    },
  },

  'POST /console/templates/preview': {
    kind: 'exempt',
    reason: 'Reads and stores nothing: renders only the text and payload in the request body.',
  },

  'GET /console/templates': {
    kind: 'tenant',
    isolation: async ({ http, acme, globex }) => {
      const globexId = await createTemplate(http, globex, 'iso-list');
      const { query, header } = spoof(globex);

      const response = await http()
        .get('/console/templates')
        .query(query)
        .set('X-Organization-Id', header)
        .set('Authorization', acme.session);

      expect(response.status).toBe(200);
      const ids = (response.body as { items: { id: string }[] }).items.map((item) => item.id);
      expect(ids).not.toContain(globexId);
    },
  },

  'GET /console/templates/:id': {
    kind: 'tenant',
    isolation: async ({ http, acme, globex }) => {
      const globexId = await createTemplate(http, globex, 'iso-get');

      const response = await http()
        .get(`/console/templates/${globexId}`)
        .set('Authorization', acme.session);

      expect(response.status).toBe(404);
      expect(response.body).not.toHaveProperty('body');
    },
  },

  'POST /console/templates/:id/versions': {
    kind: 'tenant',
    isolation: async ({ http, acme, globex }) => {
      const globexId = await createTemplate(http, globex, 'iso-revise');

      const response = await http()
        .post(`/console/templates/${globexId}/versions`)
        .set('Authorization', acme.session)
        .send({ baseVersion: 1, subject: 'Hijacked', body: 'Hijacked' });

      // 404, and Globex's text is untouched: no version 2 was written behind the 404.
      expect(response.status).toBe(404);
      const own = await http()
        .get(`/console/templates/${globexId}`)
        .set('Authorization', globex.session);
      expect(own.body).toMatchObject({ currentVersion: 1, body: 'Hi {{name}}' });
    },
  },

  'GET /console/templates/:id/versions': {
    kind: 'tenant',
    isolation: async ({ http, acme, globex }) => {
      const globexId = await createTemplate(http, globex, 'iso-history');

      const response = await http()
        .get(`/console/templates/${globexId}/versions`)
        .set('Authorization', acme.session);

      expect(response.status).toBe(404);
      expect(response.body).not.toHaveProperty('items');
    },
  },

  'GET /console/templates/:id/versions/:version': {
    kind: 'tenant',
    isolation: async ({ http, acme, globex }) => {
      const globexId = await createTemplate(http, globex, 'iso-version');

      const response = await http()
        .get(`/console/templates/${globexId}/versions/1`)
        .set('Authorization', acme.session);

      expect(response.status).toBe(404);
      expect(response.body).not.toHaveProperty('body');
    },
  },

  'DELETE /console/templates/:id': {
    kind: 'tenant',
    isolation: async ({ http, acme, globex }) => {
      const globexId = await createTemplate(http, globex, 'iso-delete');

      const response = await http()
        .delete(`/console/templates/${globexId}`)
        .set('Authorization', acme.session);

      // 404, and Globex's template is still there: it was not deleted behind the 404.
      expect(response.status).toBe(404);
      expect(await templateIds(http, globex)).toContain(globexId);
    },
  },
};

function templateBody(key: string): object {
  return { key, channel: 'email', subject: 'Hello', body: 'Hi {{name}}' };
}

/** Creates an email template for `tenant` and returns its id. */
async function createTemplate(http: World['http'], tenant: Tenant, key: string): Promise<string> {
  const response = await http()
    .post('/console/templates')
    .set('Authorization', tenant.session)
    .send(templateBody(key));
  expect(response.status).toBe(201);
  return (response.body as { id: string }).id;
}

async function templateIds(http: World['http'], tenant: Tenant): Promise<string[]> {
  const response = await http().get('/console/templates').set('Authorization', tenant.session);
  return (response.body as { items: { id: string }[] }).items.map((item) => item.id);
}

async function putEndUser(
  http: World['http'],
  tenant: Tenant,
  externalId: string,
  email: string,
): Promise<void> {
  const response = await http()
    .put(`/v1/end-users/${externalId}`)
    .set('Authorization', tenant.apiKey)
    .send({ email });
  expect(response.status).toBe(201);
}

async function endUserEmail(
  http: World['http'],
  tenant: Tenant,
  externalId: string,
): Promise<string | undefined> {
  const response = await http()
    .get(`/v1/end-users/${externalId}`)
    .set('Authorization', tenant.apiKey);
  return (response.body as { email?: string }).email;
}

async function keyIds(http: World['http'], tenant: Tenant): Promise<string[]> {
  const response = await http().get('/console/api-keys').set('Authorization', tenant.session);
  return (response.body as { items: KeyView[] }).items.map((key) => key.id);
}

/**
 * Paths where Express holds MIDDLEWARE, not endpoints. Nest mounts middleware applied to "every
 * route" as a route on each of the 35 HTTP methods, so the router lists it like an endpoint.
 * - '/{*splat}': nestjs-pino 5.3.2 request logging (LoggerModule's default forRoutes). It logs
 *   and calls next(); it never answers a request, so it can never return tenant data.
 * The inventory test checks each one is really mounted, so this list cannot quietly go stale.
 */
const MIDDLEWARE_PATHS = ['/{*splat}'];

interface Layer {
  readonly route?: { readonly path: string; readonly methods: Record<string, boolean> };
}

/**
 * The router's entries, read from the running server through Express 5's `app.router` (public
 * in Express 5.3), not from our decorators: a route added in any other way shows up too.
 */
function routerLayers(app: INestApplication<App>): Layer[] {
  const express = app.getHttpAdapter().getInstance() as { router: { stack: Layer[] } };
  return express.router.stack;
}

/** The endpoints the server answers, as "METHOD /path". */
function registeredRoutes(app: INestApplication<App>): string[] {
  return routerLayers(app).flatMap(({ route }) =>
    route === undefined || MIDDLEWARE_PATHS.includes(route.path)
      ? []
      : Object.keys(route.methods).map((method) => `${method.toUpperCase()} ${route.path}`),
  );
}

/** Signs up an organization through the API and gives it an API key. */
async function signUp(http: World['http'], name: string, email: string): Promise<Tenant> {
  const auth = (path: string) =>
    http().post(`/console/auth/${path}`).set('Origin', TEST_CONFIG.dashboard.origin);
  const registered = await auth('register').send({
    organizationName: name,
    email,
    password: PASSWORD,
  });
  const { organizationId, memberId } = registered.body as {
    organizationId: string;
    memberId: string;
  };
  const login = await auth('login').send({ email, password: PASSWORD });
  const session = `Bearer ${(login.body as { accessToken: string }).accessToken}`;
  const created = await http()
    .post('/console/api-keys')
    .set('Authorization', session)
    .send({ name: `${name} server` });
  const { id, key } = created.body as { id: string; key: string };
  return { organizationId, memberId, session, apiKey: `Bearer ${key}`, apiKeyId: id };
}

describe('tenant isolation', () => {
  let app: INestApplication<App>;
  let world: World;

  beforeAll(async () => {
    app = await createPostgresTestApp(await createTestDatabase());
    const http = () => request(app.getHttpServer());
    world = {
      http,
      acme: await signUp(http, 'Acme', 'wile@acme.example'),
      globex: await signUp(http, 'Globex', 'hank@globex.example'),
    };
  });

  afterAll(async () => {
    await app.close();
  });

  it('knows every route: each has an isolation case or a reason it needs none', () => {
    const served = registeredRoutes(app).sort();
    // Guards the guard: if reading the router broke, zero routes would "match" nothing.
    expect(served.length).toBeGreaterThan(0);
    expect(served).toEqual(Object.keys(ROUTES).sort());
    const mountedPaths = routerLayers(app).map((layer) => layer.route?.path);
    expect(mountedPaths).toEqual(expect.arrayContaining(MIDDLEWARE_PATHS));
  });

  const tenantRoutes = Object.entries(ROUTES).flatMap(([route, entry]) =>
    entry.kind === 'tenant' ? [{ route, isolation: entry.isolation }] : [],
  );

  it.each(tenantRoutes)('$route: Acme cannot reach Globex', async ({ isolation }) => {
    await isolation(world);
  });

  it('the two tenants really are separate organizations', () => {
    // Without this, a setup bug (both signing up into one organization) would make every
    // case above pass for the wrong reason.
    expect(world.acme.organizationId).not.toBe(world.globex.organizationId);
  });
});
