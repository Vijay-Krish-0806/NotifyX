/**
 * Console sign-up and login over real HTTP, against the real AppModule with in-memory storage.
 */
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp } from './test-app.js';
import type { InMemoryUnitOfWork } from './fakes/in-memory-unit-of-work.js';

const PASSWORD = 'correct horse battery staple';
const UUID = /^[0-9a-f-]{36}$/;

describe('console auth', () => {
  let app: INestApplication<App>;
  let unitOfWork: InMemoryUnitOfWork;

  beforeAll(async () => {
    ({ app, unitOfWork } = await createTestApp());
  });

  afterAll(async () => {
    await app.close();
  });

  const register = (body: object) =>
    request(app.getHttpServer()).post('/console/auth/register').send(body);
  const login = (body: object) =>
    request(app.getHttpServer()).post('/console/auth/login').send(body);

  describe('POST /console/auth/register', () => {
    it('creates an organization and its first member without any credential', async () => {
      const response = await register({
        organizationName: 'Acme',
        email: 'owner@acme.example',
        password: PASSWORD,
      });

      const body = response.body as { organizationId: unknown; memberId: unknown };
      expect(response.status).toBe(201);
      expect(body.organizationId).toMatch(UUID);
      expect(body.memberId).toMatch(UUID);
    });

    it('answers 409 when the email already has an account, whatever its capitals', async () => {
      await register({ organizationName: 'Acme', email: 'taken@acme.example', password: PASSWORD });

      const response = await register({
        organizationName: 'Other',
        email: 'TAKEN@acme.example',
        password: PASSWORD,
      });

      expect(response.status).toBe(409);
    });

    it('rejects a password shorter than 15 characters, naming the field', async () => {
      const response = await register({
        organizationName: 'Acme',
        email: 'short@acme.example',
        password: 'Tr0ub4dor&3!',
      });

      expect(response.status).toBe(400);
      expect((response.body as { issues: unknown }).issues).toEqual([
        { path: 'password', message: 'Must be at least 15 characters' },
      ]);
    });

    it('never echoes the submitted password in an error', async () => {
      const response = await register({
        organizationName: '',
        email: 'not-an-email',
        password: 'short-secret',
      });

      expect(response.status).toBe(400);
      expect(response.text).not.toContain('short-secret');
    });

    it('accepts a long passphrase with no digits or symbols', async () => {
      const response = await register({
        organizationName: 'Acme',
        email: 'passphrase@acme.example',
        password: 'the quick brown fox jumps over the lazy dog',
      });

      expect(response.status).toBe(201);
    });

    it('counts characters, not bytes: 15 emoji are a valid length', async () => {
      const response = await register({
        organizationName: 'Acme',
        email: 'emoji@acme.example',
        password: '🔒'.repeat(15),
      });

      expect(response.status).toBe(201);
    });
  });

  describe('POST /console/auth/login', () => {
    beforeAll(async () => {
      await register({
        organizationName: 'Globex',
        email: 'hank@globex.example',
        password: PASSWORD,
      });
    });

    it('accepts the right email and password, and names the member and organization', async () => {
      const response = await login({ email: 'Hank@Globex.example', password: PASSWORD });

      const member = [...unitOfWork.membersByEmail.values()].find(
        (candidate) => candidate.email === 'hank@globex.example',
      );
      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        organizationId: member?.organizationId,
        memberId: member?.id,
      });
    });

    it('answers a wrong password and an unknown email identically', async () => {
      const wrongPassword = await login({
        email: 'hank@globex.example',
        password: 'wrong password!',
      });
      const unknownEmail = await login({ email: 'nobody@globex.example', password: PASSWORD });

      expect(wrongPassword.status).toBe(401);
      expect(unknownEmail.status).toBe(401);
      expect(wrongPassword.body).toEqual(unknownEmail.body);
    });

    it('rejects a body without a password as invalid, not as a failed login', async () => {
      const response = await login({ email: 'hank@globex.example' });

      expect(response.status).toBe(400);
    });
  });
});
