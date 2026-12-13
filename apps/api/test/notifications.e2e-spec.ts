/**
 * POST /v1/notifications over real HTTP: the real controller, SendNotification use case, mustache
 * renderer, guard, validation and error filter, with in-memory storage and a fake provider
 * resolver. What the SQL does (both transactions, the attempt row, the tenant filter) is proven
 * against Postgres in packages/infrastructure's send-notification integration tests and the
 * tenant isolation suite; that real SMTP reaches Mailpit, by the adapter's integration tests.
 */
import type { INestApplication } from '@nestjs/common';
import { Channel, DeliveryStatus, toNotificationId } from '@notifyx/core';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FakeProviderResolver } from './fakes/fake-provider-resolver.js';
import type { InMemoryUnitOfWork } from './fakes/in-memory-unit-of-work.js';
import { createTestApp, TEST_CONFIG } from './test-app.js';

const PASSWORD = 'correct horse battery staple';
const PROBLEM_JSON = /^application\/problem\+json/;

interface NotificationBody {
  id: string;
  to: string;
  event: string;
  createdAt: string;
  deliveries: {
    id: string;
    channel: string;
    status: string;
    provider: string | null;
    errorCode: string | null;
  }[];
}

describe('POST /v1/notifications', () => {
  let app: INestApplication<App>;
  let storage: InMemoryUnitOfWork;
  let providers: FakeProviderResolver;
  let apiKey: string;

  const http = () => request(app.getHttpServer());
  const send = (body: unknown) =>
    http()
      .post('/v1/notifications')
      .set('Authorization', apiKey)
      .send(body as object);

  beforeAll(async () => {
    ({ app, unitOfWork: storage, providers } = await createTestApp());
    const auth = (path: string) =>
      http().post(`/console/auth/${path}`).set('Origin', TEST_CONFIG.dashboard.origin);
    await auth('register').send({
      organizationName: 'Acme',
      email: 'wile@acme.example',
      password: PASSWORD,
    });
    const login = await auth('login').send({ email: 'wile@acme.example', password: PASSWORD });
    const session = `Bearer ${(login.body as { accessToken: string }).accessToken}`;
    const key = await http()
      .post('/console/api-keys')
      .set('Authorization', session)
      .send({ name: 'Acme server' });
    apiKey = `Bearer ${(key.body as { key: string }).key}`;

    // Templates through the real console API, so they are stored exactly as in production.
    const template = (body: object) =>
      http().post('/console/templates').set('Authorization', session).send(body).expect(201);
    await template({
      key: 'order-shipped',
      channel: 'email',
      subject: 'Order {{orderId}} shipped',
      body: '<p>Hi {{name}}, order {{orderId}} is on its way.</p>',
    });
    await template({
      key: 'order-shipped',
      channel: 'sms',
      body: 'Hi {{name}}, order {{orderId}} shipped.',
    });

    // Ravi can be reached by email and SMS; Mira by email only.
    const endUser = (externalId: string, body: object) =>
      http().put(`/v1/end-users/${externalId}`).set('Authorization', apiKey).send(body).expect(201);
    await endUser('ravi', { email: 'ravi@acme.example', phone: '+919876543210' });
    await endUser('mira', { email: 'mira@acme.example' });
  });

  beforeEach(() => {
    providers.reset();
  });

  afterAll(async () => {
    await app.close();
  });

  const ORDER_SHIPPED = { event: 'order-shipped', payload: { name: 'Ravi', orderId: '42' } };

  describe('sending', () => {
    it('sends on every channel the event has a template for and answers 201 per channel', async () => {
      const response = await send({ to: 'ravi', ...ORDER_SHIPPED });

      expect(response.status).toBe(201);
      expect(response.body).toEqual({
        id: expect.any(String) as unknown,
        to: 'ravi',
        event: 'order-shipped',
        createdAt: expect.any(String) as unknown,
        // Ordered by channel, as the templates are found.
        deliveries: [
          {
            id: expect.any(String) as unknown,
            channel: 'email',
            status: 'SENT',
            provider: 'fake_email',
            errorCode: null,
          },
          {
            id: expect.any(String) as unknown,
            channel: 'sms',
            status: 'SENT',
            provider: 'fake_sms',
            errorCode: null,
          },
        ],
      });
      // No Location until GET /v1/notifications/{id} exists (step 6).
      expect(response.headers.location).toBeUndefined();
    });

    it('hands each provider the rendered message and the right address', async () => {
      await send({ to: 'ravi', ...ORDER_SHIPPED }).expect(201);

      expect(providers.sent.map(({ message }) => message)).toEqual([
        expect.objectContaining({
          channel: Channel.EMAIL,
          to: 'ravi@acme.example',
          subject: 'Order 42 shipped',
          body: '<p>Hi Ravi, order 42 is on its way.</p>',
        }),
        expect.objectContaining({
          channel: Channel.SMS,
          to: '+919876543210',
          subject: null,
          body: 'Hi Ravi, order 42 shipped.',
        }),
      ]);
    });

    it('records the notification, the full timeline and one attempt per delivery', async () => {
      const response = await send({ to: 'ravi', ...ORDER_SHIPPED, channels: ['email'] });
      const { id, deliveries } = response.body as NotificationBody;
      const deliveryId = deliveries[0]?.id;

      expect(storage.notifications.get(toNotificationId(id))).toMatchObject({
        event: 'order-shipped',
        payload: ORDER_SHIPPED.payload,
      });
      expect(
        storage.deliveryEvents
          .filter((event) => event.deliveryId === deliveryId)
          .map((event) => event.toStatus),
      ).toEqual([DeliveryStatus.PENDING, DeliveryStatus.PROCESSING, DeliveryStatus.SENT]);
      expect(storage.deliveryAttempts.filter((a) => a.deliveryId === deliveryId)).toEqual([
        expect.objectContaining({ provider: 'fake_email', attemptNo: 1, outcome: 'succeeded' }),
      ]);
    });

    it('sends only on the channels asked for', async () => {
      const response = await send({ to: 'ravi', ...ORDER_SHIPPED, channels: ['sms'] });

      expect(response.status).toBe(201);
      expect((response.body as NotificationBody).deliveries.map((d) => d.channel)).toEqual(['sms']);
      expect(providers.sent).toHaveLength(1);
    });

    it('escapes HTML in variables, so a payload cannot inject markup into an email', async () => {
      await send({
        to: 'ravi',
        event: 'order-shipped',
        payload: { name: '<script>alert(1)</script>', orderId: '42' },
        channels: ['email'],
      }).expect(201);

      expect(providers.sent[0]?.message.body).toBe(
        '<p>Hi &lt;script&gt;alert(1)&lt;&#x2F;script&gt;, order 42 is on its way.</p>',
      );
    });
  });

  describe('a channel that fails: still 201, the failure is in the body', () => {
    it('reports a provider refusal with its code, and records the attempt', async () => {
      providers.behave(Channel.EMAIL, {
        kind: 'refuse',
        result: { ok: false, retryable: false, errorCode: 'smtp_550', detail: 'No such user' },
      });

      const response = await send({ to: 'ravi', ...ORDER_SHIPPED });
      const [email, sms] = (response.body as NotificationBody).deliveries;

      expect(response.status).toBe(201);
      expect(email).toMatchObject({
        status: 'FAILED',
        provider: 'fake_email',
        errorCode: 'smtp_550',
      });
      // One channel failing does not stop the next.
      expect(sms).toMatchObject({ status: 'SENT' });
      expect(storage.deliveryAttempts.find((a) => a.deliveryId === email?.id)).toMatchObject({
        outcome: 'failed',
        errorCode: 'smtp_550',
        retryable: false,
      });
    });

    it('ends a retryable failure FAILED too: nothing retries until M6', async () => {
      providers.behave(Channel.EMAIL, {
        kind: 'refuse',
        result: { ok: false, retryable: true, errorCode: 'timeout', detail: 'No answer in 15 s' },
      });

      const response = await send({ to: 'ravi', ...ORDER_SHIPPED, channels: ['email'] });
      const [email] = (response.body as NotificationBody).deliveries;

      expect(email).toMatchObject({ status: 'FAILED', errorCode: 'timeout' });
      expect(storage.deliveryAttempts.find((a) => a.deliveryId === email?.id)?.retryable).toBe(
        true,
      );
    });

    it('fails a channel with no provider configured, without an attempt', async () => {
      providers.behave(Channel.SMS, { kind: 'unconfigured' });

      const response = await send({ to: 'ravi', ...ORDER_SHIPPED, channels: ['sms'] });
      const [sms] = (response.body as NotificationBody).deliveries;

      expect(sms).toMatchObject({
        status: 'FAILED',
        provider: null,
        errorCode: 'no_provider_configured',
      });
      expect(storage.deliveryAttempts.some((a) => a.deliveryId === sms?.id)).toBe(false);
    });

    it('fails a channel the person has no address for, and calls no provider', async () => {
      // Mira has no phone number.
      const response = await send({ to: 'mira', ...ORDER_SHIPPED });

      expect((response.body as NotificationBody).deliveries).toEqual([
        expect.objectContaining({ channel: 'email', status: 'SENT' }),
        expect.objectContaining({ channel: 'sms', status: 'FAILED', errorCode: 'missing_contact' }),
      ]);
      expect(providers.sent.map(({ message }) => message.channel)).toEqual([Channel.EMAIL]);
    });

    it('fails a channel whose template needs a variable the payload lacks, and sends nothing', async () => {
      const response = await send({
        to: 'ravi',
        event: 'order-shipped',
        payload: { name: 'Ravi' },
      });

      expect((response.body as NotificationBody).deliveries.map((d) => d.errorCode)).toEqual([
        'missing_variables',
        'missing_variables',
      ]);
      expect(providers.sent).toEqual([]);
    });
  });

  describe('refused requests: 400, nothing stored', () => {
    it('refuses a `to` that names no end user', async () => {
      const before = storage.notifications.size;

      const response = await send({ to: 'nobody', ...ORDER_SHIPPED });

      expect(response.status).toBe(400);
      expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
      expect(response.body).toMatchObject({ code: 'notification.unknown_recipient' });
      expect(storage.notifications.size).toBe(before);
    });

    it('refuses an event with no template, which is often a typo', async () => {
      const response = await send({ to: 'ravi', event: 'order-shiped', payload: {} });

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ code: 'notification.no_templates' });
    });

    it('refuses channels the event has no template on', async () => {
      const response = await send({ to: 'ravi', ...ORDER_SHIPPED, channels: ['push'] });

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ code: 'notification.no_templates' });
    });

    it('refuses an invalid body, naming each field', async () => {
      const response = await send({ to: 'user 42', event: 'Order', payload: [], extra: 1 });

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ code: 'request.invalid_body' });
      const pointers = (response.body as { errors: { pointer: string }[] }).errors.map(
        (error) => error.pointer,
      );
      expect(pointers.sort()).toEqual(['#/event', '#/extra', '#/payload', '#/to']);
    });

    it('refuses an organizationId in the body: the tenant comes from the API key', async () => {
      const response = await send({ to: 'ravi', ...ORDER_SHIPPED, organizationId: 'someone-else' });

      expect(response.status).toBe(400);
      expect((response.body as { errors: unknown[] }).errors).toEqual([
        { pointer: '#/organizationId', detail: 'Unknown field' },
      ]);
    });

    it('answers 400, not 500, to a payload nested deep enough to overflow a recursive check', async () => {
      // About 80 KB: under the 100 KB body limit, so it reaches validation.
      const depth = 40_000;
      const deep = `${'['.repeat(depth)}1${']'.repeat(depth)}`;

      const response = await http()
        .post('/v1/notifications')
        .set('Authorization', apiKey)
        .set('Content-Type', 'application/json')
        .send(`{"to":"ravi","event":"order-shipped","payload":{"deep":${deep}}}`);

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ code: 'request.invalid_body' });
    });

    it('refuses a request without an API key', async () => {
      const response = await http()
        .post('/v1/notifications')
        .send({ to: 'ravi', ...ORDER_SHIPPED });

      expect(response.status).toBe(401);
      expect(providers.sent).toEqual([]);
    });
  });

  describe('Idempotency-Key: a retry gets the first answer, never a second send', () => {
    const sendWithKey = (key: string | string[], body: unknown) =>
      http()
        .post('/v1/notifications')
        .set('Authorization', apiKey)
        // An array sends one header line per value: superagent passes it to Node's
        // setHeader, which documents arrays. superagent's types only list a string.
        .set('Idempotency-Key', key as string)
        .send(body as object);

    it('answers a repeat with the first notification, marked replayed, and sends once', async () => {
      const body = { to: 'ravi', ...ORDER_SHIPPED };
      const notificationsBefore = storage.notifications.size;

      const first = await sendWithKey('retry-same-body', body);
      const retry = await sendWithKey('retry-same-body', body);

      expect(first.status).toBe(201);
      expect(first.headers['idempotent-replayed']).toBeUndefined();
      expect(retry.status).toBe(201);
      expect(retry.headers['idempotent-replayed']).toBe('true');
      expect(retry.body).toEqual(first.body);
      expect(storage.notifications.size).toBe(notificationsBefore + 1);
      // Two channels, one send each: the retry called no provider.
      expect(providers.sent).toHaveLength(2);
    });

    it('replays a failed delivery as failed, with its error code: the retry sends nothing new', async () => {
      const body = { to: 'mira', ...ORDER_SHIPPED, channels: ['sms'] };

      const first = await sendWithKey('retry-failed', body);
      const retry = await sendWithKey('retry-failed', body);

      expect((first.body as NotificationBody).deliveries[0]).toMatchObject({
        status: 'FAILED',
        errorCode: 'missing_contact',
      });
      expect(retry.body).toEqual(first.body);
    });

    it('treats the same JSON with other key order and spacing as the same request', async () => {
      const raw = (json: string) =>
        http()
          .post('/v1/notifications')
          .set('Authorization', apiKey)
          .set('Idempotency-Key', 'retry-reordered')
          .set('Content-Type', 'application/json')
          .send(json);

      const first = await raw(
        '{"to":"ravi","event":"order-shipped","payload":{"name":"Ravi","orderId":"42"}}',
      );
      const retry = await raw(
        '{ "payload": { "orderId": "42", "name": "Ravi" },\n  "event": "order-shipped", "to": "ravi" }',
      );

      expect(retry.status).toBe(201);
      expect(retry.headers['idempotent-replayed']).toBe('true');
      expect((retry.body as NotificationBody).id).toBe((first.body as NotificationBody).id);
    });

    it('refuses the same key with a different body: 422, nothing stored or sent', async () => {
      await sendWithKey('reused-key', { to: 'ravi', ...ORDER_SHIPPED }).expect(201);
      const notificationsBefore = storage.notifications.size;
      providers.reset();

      const response = await sendWithKey('reused-key', { to: 'mira', ...ORDER_SHIPPED });

      expect(response.status).toBe(422);
      expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
      expect(response.body).toMatchObject({ code: 'idempotency.key_reused' });
      expect(storage.notifications.size).toBe(notificationsBefore);
      expect(providers.sent).toEqual([]);
    });

    it('keeps the key free after a refused request, so the corrected request is sent', async () => {
      const refused = await sendWithKey('fix-then-retry', { to: 'nobody', ...ORDER_SHIPPED });
      const corrected = await sendWithKey('fix-then-retry', { to: 'ravi', ...ORDER_SHIPPED });

      expect(refused.status).toBe(400);
      expect(corrected.status).toBe(201);
      expect(corrected.headers['idempotent-replayed']).toBeUndefined();
    });

    it('stores a new notification for each send without a key', async () => {
      const body = { to: 'ravi', ...ORDER_SHIPPED, channels: ['email'] };

      const first = await send(body);
      const second = await send(body);

      expect((second.body as NotificationBody).id).not.toBe((first.body as NotificationBody).id);
    });

    it.each([
      ['an empty key', ''],
      ['a key of 256 characters', 'x'.repeat(256)],
      ['two Idempotency-Key headers', ['a', 'b']],
    ])('refuses %s with 400 idempotency.invalid_key, nothing stored', async (_case, key) => {
      const notificationsBefore = storage.notifications.size;

      const response = await sendWithKey(key, { to: 'ravi', ...ORDER_SHIPPED });

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ code: 'idempotency.invalid_key' });
      expect(storage.notifications.size).toBe(notificationsBefore);
    });

    it('answers 400, not 500, to a keyed body nested deep enough to overflow a recursive hash', async () => {
      const depth = 40_000;
      const deep = `${'['.repeat(depth)}1${']'.repeat(depth)}`;

      const response = await http()
        .post('/v1/notifications')
        .set('Authorization', apiKey)
        .set('Idempotency-Key', 'deep-body')
        .set('Content-Type', 'application/json')
        .send(`{"to":"ravi","event":"order-shipped","payload":{"deep":${deep}}}`);

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ code: 'request.invalid_body' });
    });
  });

  it('keeps the recipient: an end user with notifications can no longer be deleted', async () => {
    await send({ to: 'mira', ...ORDER_SHIPPED, channels: ['email'] }).expect(201);

    const response = await http().delete('/v1/end-users/mira').set('Authorization', apiKey);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: 'end_user.has_notifications' });
  });
});
