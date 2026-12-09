/**
 * /console/templates over real HTTP: the real controller, service, core rules, guard, validation
 * and error filter, with in-memory storage. What the SQL does (the conditional UPDATE behind
 * 409 version_conflict under real concurrency, the unique key, the cascade and the foreign key
 * behind 409 in_use, the tenant filter) is proven against Postgres in the repository's
 * integration tests and the tenant isolation suite.
 */
import type { INestApplication } from '@nestjs/common';
import { toTemplateId } from '@notifyx/core';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { InMemoryUnitOfWork } from './fakes/in-memory-unit-of-work.js';
import { createTestApp, TEST_CONFIG } from './test-app.js';

const PASSWORD = 'correct horse battery staple';
const PROBLEM_JSON = /^application\/problem\+json/;
// A well-formed UUID that no template has.
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

const SHIPPED_EMAIL = {
  key: 'order-shipped',
  channel: 'email',
  category: 'transactional',
  subject: 'Your order {{orderId}} shipped',
  body: 'Hi {{name}}, it is on its way.',
};

interface Detail {
  readonly id: string;
  readonly currentVersion: number;
}

describe('/console/templates', () => {
  let app: INestApplication<App>;
  let storage: InMemoryUnitOfWork;
  let session: string;
  let apiKey: string;

  const http = () => request(app.getHttpServer());
  const create = (body: object) =>
    http().post('/console/templates').set('Authorization', session).send(body);
  const get = (path = '') => http().get(`/console/templates${path}`).set('Authorization', session);
  const save = (id: string, body: object) =>
    http().post(`/console/templates/${id}/versions`).set('Authorization', session).send(body);
  const remove = (id: string) =>
    http().delete(`/console/templates/${id}`).set('Authorization', session);

  /** Creates a template and returns its id, for tests that need one of their own. */
  const created = async (body: object): Promise<string> => {
    const response = await create(body);
    expect(response.status).toBe(201);
    return (response.body as Detail).id;
  };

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
    const key = await http()
      .post('/console/api-keys')
      .set('Authorization', session)
      .send({ name: 'Acme server' });
    apiKey = `Bearer ${(key.body as { key: string }).key}`;
  });

  afterAll(async () => {
    await app.close();
  });

  describe('POST /console/templates', () => {
    it('creates version 1: 201, a Location and the template with its text', async () => {
      const response = await create(SHIPPED_EMAIL);

      expect(response.status).toBe(201);
      const id = (response.body as Detail).id;
      expect(response.headers.location).toBe(`/console/templates/${id}`);
      expect(response.body).toEqual({
        id: expect.any(String) as unknown,
        ...SHIPPED_EMAIL,
        currentVersion: 1,
        createdAt: expect.any(String) as unknown,
        updatedAt: expect.any(String) as unknown,
      });
      expect(storage.templateVersions.filter((v) => v.templateId === toTemplateId(id))).toEqual([
        expect.objectContaining({ version: 1, subject: SHIPPED_EMAIL.subject }),
      ]);
    });

    it('refuses a second template for the same event and channel: 409', async () => {
      await created({ ...SHIPPED_EMAIL, key: 'welcome' });

      const response = await create({ ...SHIPPED_EMAIL, key: 'welcome', body: 'Other text' });

      expect(response.status).toBe(409);
      expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
      expect(response.body).toMatchObject({ code: 'template.already_exists' });
    });

    it('allows the same event on another channel', async () => {
      await created({ ...SHIPPED_EMAIL, key: 'password-reset' });

      const response = await create({
        key: 'password-reset',
        channel: 'sms',
        body: 'Reset: {{link}}',
      });

      expect(response.status).toBe(201);
      expect(response.body).toMatchObject({ channel: 'sms', subject: null, category: null });
    });

    it.each([
      [
        'an email without a subject',
        { channel: 'email', subject: null },
        'template.subject_required',
      ],
      ['an SMS with a subject', { channel: 'sms', subject: 'Hi' }, 'template.subject_not_allowed'],
    ])('refuses %s with 400 and the rule broken', async (_case, change, code) => {
      const response = await create({ ...SHIPPED_EMAIL, key: 'rule-check', ...change });

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ code });
    });

    it('refuses a malformed body with 400, naming each field', async () => {
      const response = await create({
        key: 'Order Shipped',
        channel: 'fax',
        body: 'x',
        subjct: 'Hi',
      });

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ code: 'request.invalid_body' });
      const pointers = (response.body as { errors: { pointer: string }[] }).errors.map(
        (error) => error.pointer,
      );
      expect(pointers.sort()).toEqual(['#/channel', '#/key', '#/subjct']);
    });
  });

  describe('template syntax, checked when saved', () => {
    it('refuses a create whose body is not a valid template: 400, naming field and reason', async () => {
      const response = await create({ ...SHIPPED_EMAIL, key: 'broken', body: 'Hi {{#items}}' });

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({
        code: 'template.invalid_syntax',
        detail: 'The body is not a valid template: Unclosed section "items" at 13',
      });
    });

    it('refuses unescaped output in an edit, so payload values are always escaped', async () => {
      const id = await created({ ...SHIPPED_EMAIL, key: 'no-raw' });

      const response = await save(id, { baseVersion: 1, subject: '{{{name}}}', body: 'Hi' });

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ code: 'template.invalid_syntax' });
      expect((await get(`/${id}`)).body).toMatchObject({ currentVersion: 1 });
    });
  });

  describe('POST /console/templates/preview', () => {
    const preview = (body: object) =>
      http().post('/console/templates/preview').set('Authorization', session).send(body);

    it('renders unsaved text with the payload, HTML-escaping only the email body', async () => {
      const response = await preview({
        channel: 'email',
        subject: 'Order {{orderId}} for {{name}}',
        body: '<p>Hi {{name}}</p>{{#items}}<li>{{title}}</li>{{/items}}',
        payload: { name: 'Tom & <Jerry>', orderId: 'A-42', items: [{ title: 'Pen' }] },
      });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        subject: 'Order A-42 for Tom & <Jerry>',
        body: '<p>Hi Tom &amp; &lt;Jerry&gt;</p><li>Pen</li>',
        missingVariables: [],
      });
    });

    it('lists the variables the payload is missing', async () => {
      const response = await preview({
        channel: 'sms',
        body: 'Code {{code}} for {{user.name}}, valid {{minutes}} min',
        payload: { minutes: 10 },
      });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        subject: null,
        body: 'Code  for , valid 10 min',
        missingVariables: ['code', 'user.name'],
      });
    });

    it('stores nothing', async () => {
      const before = storage.templateVersions.length;

      await preview({ channel: 'push', body: 'Hi' });

      expect(storage.templateVersions).toHaveLength(before);
    });

    it.each([
      ['an email without a subject', { channel: 'email', body: 'Hi' }, 'template.subject_required'],
      ['invalid syntax', { channel: 'push', body: '{{#a}}' }, 'template.invalid_syntax'],
      [
        'output over the limit',
        // 10 000 items x 100 characters = 1 000 000 characters, past the 512 KiB limit.
        {
          channel: 'sms',
          body: `{{#items}}${'x'.repeat(100)}{{/items}}`,
          payload: { items: Array.from({ length: 10_000 }, () => 1) },
        },
        'template.output_too_large',
      ],
      [
        'a payload that is not an object',
        { channel: 'sms', body: 'Hi', payload: [] },
        'request.invalid_body',
      ],
    ])('refuses %s with 400', async (_case, body, code) => {
      const response = await preview(body);

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ code });
    });

    it('needs a session like every /console route', async () => {
      const response = await http()
        .post('/console/templates/preview')
        .send({ channel: 'sms', body: 'Hi' });

      expect(response.status).toBe(401);
    });
  });

  describe('GET', () => {
    it('lists the templates by key, without their text', async () => {
      const response = await get();

      expect(response.status).toBe(200);
      const items = (response.body as { items: Record<string, unknown>[] }).items;
      const keys = items.map((item) => `${String(item.key)}/${String(item.channel)}`);
      expect(keys).toEqual([...keys].sort());
      expect(items.length).toBeGreaterThan(0);
      for (const item of items) {
        expect(item).not.toHaveProperty('body');
        expect(item).not.toHaveProperty('subject');
      }
    });

    it('returns one template with its current text', async () => {
      const id = await created({ ...SHIPPED_EMAIL, key: 'read-me' });

      const response = await get(`/${id}`);

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ id, key: 'read-me', currentVersion: 1 });
    });

    it.each([
      ['an unknown id', UNKNOWN_ID],
      ['a malformed id (never queried)', 'not-a-uuid'],
    ])('answers 404 for %s', async (_case, id) => {
      const response = await get(`/${id}`);

      expect(response.status).toBe(404);
      expect(response.body).toMatchObject({ code: 'template.not_found' });
    });
  });

  describe('POST /console/templates/:id/versions', () => {
    it('saves an edit as version 2, which is now current; version 1 is kept as it was', async () => {
      const id = await created({ ...SHIPPED_EMAIL, key: 'edit-me' });

      const response = await save(id, { baseVersion: 1, subject: 'Shipped!', body: 'New text' });

      expect(response.status).toBe(201);
      expect(response.headers.location).toBe(`/console/templates/${id}/versions/2`);
      expect(response.body).toMatchObject({
        id,
        currentVersion: 2,
        subject: 'Shipped!',
        body: 'New text',
      });
      expect((await get(`/${id}`)).body).toMatchObject({ currentVersion: 2, body: 'New text' });
      expect((await get(`/${id}/versions/1`)).body).toMatchObject({
        version: 1,
        body: SHIPPED_EMAIL.body,
      });
    });

    it('refuses an edit made against an old version: 409, and nothing is stored', async () => {
      const id = await created({ ...SHIPPED_EMAIL, key: 'two-editors' });
      // Editor A and editor B both opened version 1. A saves first.
      await save(id, { baseVersion: 1, subject: 'From A', body: 'A' });

      const fromB = await save(id, { baseVersion: 1, subject: 'From B', body: 'B' });

      expect(fromB.status).toBe(409);
      expect(fromB.body).toMatchObject({ code: 'template.version_conflict' });
      // A's text is still live: B's stale edit did not silently undo it ("lost update").
      expect((await get(`/${id}`)).body).toMatchObject({ currentVersion: 2, body: 'A' });
    });

    it('applies the channel rule to edits too', async () => {
      const id = await created({ ...SHIPPED_EMAIL, key: 'keep-subject' });

      const response = await save(id, { baseVersion: 1, body: 'No subject now' });

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ code: 'template.subject_required' });
    });

    it('answers 404 for an unknown template', async () => {
      const response = await save(UNKNOWN_ID, { baseVersion: 1, subject: 'S', body: 'B' });

      expect(response.status).toBe(404);
      expect(response.body).toMatchObject({ code: 'template.not_found' });
    });

    it('refuses to change the key or channel (400, unknown field)', async () => {
      const id = await created({ ...SHIPPED_EMAIL, key: 'fixed-key' });

      const response = await save(id, { baseVersion: 1, subject: 'S', body: 'B', channel: 'sms' });

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ errors: [{ pointer: '#/channel' }] });
    });
  });

  describe('GET /console/templates/:id/versions', () => {
    it('lists the history, newest first', async () => {
      const id = await created({ ...SHIPPED_EMAIL, key: 'history' });
      await save(id, { baseVersion: 1, subject: 'S2', body: 'Second' });
      await save(id, { baseVersion: 2, subject: 'S3', body: 'Third' });

      const response = await get(`/${id}/versions`);

      expect(response.status).toBe(200);
      expect(
        (response.body as { items: { version: number }[] }).items.map((v) => v.version),
      ).toEqual([3, 2, 1]);
    });

    it('answers 404 for an unknown template', async () => {
      const response = await get(`/${UNKNOWN_ID}/versions`);

      expect(response.status).toBe(404);
      expect(response.body).toMatchObject({ code: 'template.not_found' });
    });

    it.each(['9', '0', '01', '1e0', 'abc'])(
      'answers 404 for version "%s" (missing or not a plain number)',
      async (version) => {
        const id = await created({ ...SHIPPED_EMAIL, key: `version-${version.toLowerCase()}` });

        const response = await get(`/${id}/versions/${version}`);

        expect(response.status).toBe(404);
        expect(response.body).toMatchObject({ code: 'template_version.not_found' });
      },
    );
  });

  describe('DELETE /console/templates/:id', () => {
    it('deletes the template with all its versions: 204, then 404', async () => {
      const id = await created({ ...SHIPPED_EMAIL, key: 'delete-me' });
      await save(id, { baseVersion: 1, subject: 'S', body: 'B' });

      expect((await remove(id)).status).toBe(204);

      expect((await get(`/${id}`)).status).toBe(404);
      expect(storage.templateVersions.some((v) => v.templateId === toTemplateId(id))).toBe(false);
      expect((await remove(id)).status).toBe(404);
    });

    it('refuses to delete a template deliveries were rendered with: 409, nothing deleted', async () => {
      const id = await created({ ...SHIPPED_EMAIL, key: 'used' });
      storage.templatesInUse.add(toTemplateId(id));

      const response = await remove(id);

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({ code: 'template.in_use' });
      expect((await get(`/${id}`)).status).toBe(200);
    });

    it('answers 404 for a malformed id', async () => {
      const response = await remove('not-a-uuid');

      expect(response.status).toBe(404);
      expect(response.body).toMatchObject({ code: 'template.not_found' });
    });
  });

  describe('authentication', () => {
    it('refuses a request without a session: 401', async () => {
      expect((await http().get('/console/templates')).status).toBe(401);
    });

    it('refuses an API key: templates are changed in the dashboard only', async () => {
      const response = await http()
        .post('/console/templates')
        .set('Authorization', apiKey)
        .send({ ...SHIPPED_EMAIL, key: 'from-a-key' });

      expect(response.status).toBe(401);
    });
  });
});
