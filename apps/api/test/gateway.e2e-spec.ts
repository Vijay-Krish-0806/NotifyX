/**
 * The gateway guard, tested through real HTTP requests against the real AppModule.
 *
 * The app has no protected routes yet (those arrive in M3 steps 2 to 4), so ProbeController
 * adds one route per case. The authenticators are fakes that accept exactly one credential,
 * sent in a test-only header; how real credentials travel is decided in steps 2 and 3.
 */
import { Controller, type INestApplication, Get } from '@nestjs/common';
import { type TenantContext, toApiKeyId, toMemberId, toOrganizationId } from '@notifyx/core';
import type { Request } from 'express';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiKeyAuth, Public, SessionAuth } from '../src/gateway/auth-strategy.js';
import type { AuthenticationResult, Authenticator } from '../src/gateway/authenticator.js';
import { Tenant } from '../src/gateway/tenant.decorator.js';
import { createTestApp } from './test-app.js';

const CREDENTIAL_HEADER = 'x-test-credential';

const MEMBER_TENANT: TenantContext = {
  organizationId: toOrganizationId('org-acme'),
  actor: { kind: 'member', memberId: toMemberId('member-1') },
};
const API_KEY_TENANT: TenantContext = {
  organizationId: toOrganizationId('org-globex'),
  actor: { kind: 'apiKey', apiKeyId: toApiKeyId('key-1') },
};

/** Accepts one credential value and answers with a fixed tenant; rejects anything else. */
function fakeAuthenticator(validCredential: string, tenant: TenantContext) {
  const authenticate = vi.fn((incoming: Request): Promise<AuthenticationResult> =>
    Promise.resolve(
      incoming.header(CREDENTIAL_HEADER) === validCredential
        ? { authenticated: true, tenant }
        : { authenticated: false },
    ),
  );
  return { authenticate } satisfies Authenticator;
}

@Controller('probe')
class ProbeController {
  @Public()
  @Get('public')
  open(): { readonly ok: true } {
    return { ok: true };
  }

  @SessionAuth()
  @Get('console')
  console(@Tenant() tenant: TenantContext): TenantContext {
    return tenant;
  }

  @ApiKeyAuth()
  @Get('api')
  api(@Tenant() tenant: TenantContext): TenantContext {
    return tenant;
  }

  // Deliberately undecorated: the forgotten-decorator mistake the guard must catch.
  @Get('forgotten')
  forgotten(): { readonly ok: true } {
    return { ok: true };
  }

  @Public()
  @Get('public-with-tenant')
  misuse(@Tenant() tenant: TenantContext): TenantContext {
    return tenant;
  }
}

@SessionAuth()
@Controller('probe-class')
class ClassLevelProbeController {
  @Get('inherited')
  inherited(@Tenant() tenant: TenantContext): TenantContext {
    return tenant;
  }

  @Public()
  @Get('overridden')
  overridden(): { readonly ok: true } {
    return { ok: true };
  }
}

describe('gateway auth guard', () => {
  let app: INestApplication<App>;
  const session = fakeAuthenticator('valid-session', MEMBER_TENANT);
  const apiKey = fakeAuthenticator('valid-api-key', API_KEY_TENANT);

  beforeAll(async () => {
    ({ app } = await createTestApp({
      controllers: [ProbeController, ClassLevelProbeController],
      sessionAuthenticator: session,
      apiKeyAuthenticator: apiKey,
    }));
  });

  beforeEach(() => {
    session.authenticate.mockClear();
    apiKey.authenticate.mockClear();
  });

  afterAll(async () => {
    await app.close();
  });

  it('lets anyone reach a public route without asking an authenticator', async () => {
    const response = await request(app.getHttpServer()).get('/probe/public');

    expect(response.status).toBe(200);
    expect(session.authenticate).not.toHaveBeenCalled();
    expect(apiKey.authenticate).not.toHaveBeenCalled();
  });

  it('keeps the health probes public', async () => {
    const response = await request(app.getHttpServer()).get('/health/live');

    expect(response.status).toBe(200);
  });

  it('refuses a route that declares no auth strategy, without asking an authenticator', async () => {
    const response = await request(app.getHttpServer())
      .get('/probe/forgotten')
      .set(CREDENTIAL_HEADER, 'valid-session');

    expect(response.status).toBe(500);
    expect(response.body).toEqual({ statusCode: 500, message: 'Internal server error' });
    expect(session.authenticate).not.toHaveBeenCalled();
    expect(apiKey.authenticate).not.toHaveBeenCalled();
  });

  it('rejects a session route when no credential is sent', async () => {
    const response = await request(app.getHttpServer()).get('/probe/console');

    expect(response.status).toBe(401);
  });

  it('gives a session route the tenant its authenticator verified', async () => {
    const response = await request(app.getHttpServer())
      .get('/probe/console')
      .set(CREDENTIAL_HEADER, 'valid-session');

    expect(response.status).toBe(200);
    expect(response.body).toEqual(MEMBER_TENANT);
  });

  it('does not open a session route with a valid API key', async () => {
    const response = await request(app.getHttpServer())
      .get('/probe/console')
      .set(CREDENTIAL_HEADER, 'valid-api-key');

    expect(response.status).toBe(401);
    expect(apiKey.authenticate).not.toHaveBeenCalled();
  });

  it('gives an API key route the tenant its authenticator verified', async () => {
    const response = await request(app.getHttpServer())
      .get('/probe/api')
      .set(CREDENTIAL_HEADER, 'valid-api-key');

    expect(response.status).toBe(200);
    expect(response.body).toEqual(API_KEY_TENANT);
  });

  it('does not open an API key route with a valid session', async () => {
    const response = await request(app.getHttpServer())
      .get('/probe/api')
      .set(CREDENTIAL_HEADER, 'valid-session');

    expect(response.status).toBe(401);
    expect(session.authenticate).not.toHaveBeenCalled();
  });

  it('answers 500, not 200, when an authenticator fails', async () => {
    session.authenticate.mockRejectedValueOnce(new Error('database unreachable'));

    const response = await request(app.getHttpServer())
      .get('/probe/console')
      .set(CREDENTIAL_HEADER, 'valid-session');

    expect(response.status).toBe(500);
    // The real error goes to the log, never to the caller.
    expect(JSON.stringify(response.body)).not.toContain('database unreachable');
  });

  it('applies a class-level strategy to every route of the controller', async () => {
    const rejected = await request(app.getHttpServer()).get('/probe-class/inherited');
    const accepted = await request(app.getHttpServer())
      .get('/probe-class/inherited')
      .set(CREDENTIAL_HEADER, 'valid-session');

    expect(rejected.status).toBe(401);
    expect(accepted.body).toEqual(MEMBER_TENANT);
  });

  it('lets a method-level strategy override the class-level one', async () => {
    const response = await request(app.getHttpServer()).get('/probe-class/overridden');

    expect(response.status).toBe(200);
  });

  it('refuses to hand a tenant to a handler on a public route', async () => {
    const response = await request(app.getHttpServer()).get('/probe/public-with-tenant');

    expect(response.status).toBe(500);
  });
});
