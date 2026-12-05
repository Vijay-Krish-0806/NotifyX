import { normalizeEmail } from '@notifyx/core';
import { Argon2idPasswordHasher, UuidV7IdGenerator } from '@notifyx/infrastructure';
import type { PinoLogger } from 'nestjs-pino';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InMemoryUnitOfWork } from '../../../test/fakes/in-memory-unit-of-work.js';
import { TEST_CONFIG } from '../../../test/test-app.js';
import { AccessTokens } from '../session/access-tokens.js';
import { RefreshTokens } from '../session/refresh-tokens.js';
import { ConsoleAuthService } from './console-auth.service.js';

const NOW = new Date('2026-12-03T10:00:00.000Z');
const PASSWORD = 'correct horse battery staple';

describe('ConsoleAuthService', () => {
  let unitOfWork: InMemoryUnitOfWork;
  let hasher: Argon2idPasswordHasher;
  let accessTokens: AccessTokens;
  let service: ConsoleAuthService;

  beforeEach(() => {
    unitOfWork = new InMemoryUnitOfWork();
    // Real argon2id at the smallest cost: real hashing behaviour, fast tests.
    hasher = new Argon2idPasswordHasher({ memoryKib: 8, passes: 1, parallelism: 1 });
    const clock = { now: () => NOW };
    const ids = new UuidV7IdGenerator();
    accessTokens = new AccessTokens(TEST_CONFIG, clock);
    const logger = { warn: vi.fn() } as unknown as PinoLogger;
    const refreshTokens = new RefreshTokens(TEST_CONFIG, unitOfWork, ids, clock, logger);
    service = new ConsoleAuthService(unitOfWork, hasher, ids, clock, accessTokens, refreshTokens);
  });

  const register = (email = 'Asha@Acme.example') =>
    service.register({ organizationName: 'Acme', email, password: PASSWORD });

  it('creates the organization and its first member together', async () => {
    const { organizationId, memberId } = await register();

    const member = unitOfWork.membersByEmail.get(normalizeEmail('asha@acme.example'));
    expect(unitOfWork.organizations.get(organizationId)?.name).toBe('Acme');
    expect(member).toMatchObject({ id: memberId, organizationId, createdAt: NOW });
  });

  it('stores a hash of the password, never the password', async () => {
    await register();

    const member = unitOfWork.membersByEmail.get(normalizeEmail('asha@acme.example'));
    expect(member?.passwordHash).toMatch(/^\$argon2id\$/);
    expect(member?.passwordHash).not.toContain(PASSWORD);
  });

  it('verifies the right password, whatever the capitals in the email', async () => {
    const { memberId } = await register();

    const result = await service.checkCredentials('ASHA@acme.EXAMPLE', PASSWORD);

    expect(result).toMatchObject({ verified: true, member: { id: memberId } });
  });

  it('refuses a wrong password', async () => {
    await register();

    const result = await service.checkCredentials('asha@acme.example', 'not the password at all');

    expect(result).toEqual({ verified: false });
  });

  it('refuses an unknown email with the same answer as a wrong password', async () => {
    const result = await service.checkCredentials('nobody@acme.example', PASSWORD);

    expect(result).toEqual({ verified: false });
  });

  it('still runs the slow password check for an unknown email, so timing reveals nothing', async () => {
    await register();
    const verify = vi.spyOn(hasher, 'verify');

    await service.checkCredentials('nobody@acme.example', PASSWORD);
    await service.checkCredentials('asha@acme.example', 'not the password at all');

    expect(verify).toHaveBeenCalledTimes(2);
  });

  it('logs in with an access token that names the member and their organization', async () => {
    const { organizationId, memberId } = await register();

    const outcome = await service.logIn('asha@acme.example', PASSWORD);

    const token = outcome.loggedIn ? outcome.accessToken.token : '';
    await expect(accessTokens.verify(token)).resolves.toEqual({
      organizationId,
      actor: { kind: 'member', memberId },
    });
  });

  it('issues no token for a wrong password', async () => {
    await register();
    const issue = vi.spyOn(accessTokens, 'issue');

    const outcome = await service.logIn('asha@acme.example', 'not the password at all');

    expect(outcome).toEqual({ loggedIn: false });
    expect(issue).not.toHaveBeenCalled();
  });

  it('starts a refresh token family at login, and trades it for a new pair once', async () => {
    const { memberId } = await register();
    const login = await service.logIn('asha@acme.example', PASSWORD);
    const refreshToken = login.loggedIn ? login.refreshToken.token : '';

    const refreshed = await service.refresh(refreshToken);
    const replayed = await service.refresh(refreshToken);

    const accessToken = refreshed.refreshed ? refreshed.accessToken.token : '';
    await expect(accessTokens.verify(accessToken)).resolves.toMatchObject({
      actor: { kind: 'member', memberId },
    });
    expect(replayed).toEqual({ refreshed: false });
  });
});
