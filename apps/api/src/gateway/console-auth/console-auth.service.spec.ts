import { normalizeEmail } from '@notifyx/core';
import { Argon2idPasswordHasher, UuidV7IdGenerator } from '@notifyx/infrastructure';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InMemoryUnitOfWork } from '../../../test/fakes/in-memory-unit-of-work.js';
import { ConsoleAuthService } from './console-auth.service.js';

const NOW = new Date('2026-12-03T10:00:00.000Z');
const PASSWORD = 'correct horse battery staple';

describe('ConsoleAuthService', () => {
  let unitOfWork: InMemoryUnitOfWork;
  let hasher: Argon2idPasswordHasher;
  let service: ConsoleAuthService;

  beforeEach(() => {
    unitOfWork = new InMemoryUnitOfWork();
    // Real argon2id at the smallest cost: real hashing behaviour, fast tests.
    hasher = new Argon2idPasswordHasher({ memoryKib: 8, passes: 1, parallelism: 1 });
    service = new ConsoleAuthService(unitOfWork, hasher, new UuidV7IdGenerator(), {
      now: () => NOW,
    });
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
});
