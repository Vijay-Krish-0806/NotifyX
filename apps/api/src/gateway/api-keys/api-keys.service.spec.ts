import { type TenantContext, toMemberId, toOrganizationId } from '@notifyx/core';
import { UuidV7IdGenerator } from '@notifyx/infrastructure';
import type { PinoLogger } from 'nestjs-pino';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InMemoryUnitOfWork } from '../../../test/fakes/in-memory-unit-of-work.js';
import { ApiKeysService } from './api-keys.service.js';

const NOW = new Date('2026-12-06T10:00:00.000Z');
const tenant: TenantContext = {
  organizationId: toOrganizationId('0193a0b0-0000-7000-8000-0000000000aa'),
  actor: { kind: 'member', memberId: toMemberId('0193a0b0-0000-7000-8000-000000000001') },
};

describe('ApiKeysService', () => {
  let info: ReturnType<typeof vi.fn>;
  let service: ApiKeysService;

  beforeEach(() => {
    info = vi.fn();
    service = new ApiKeysService(
      new InMemoryUnitOfWork(),
      new UuidV7IdGenerator(),
      { now: () => NOW },
      // Only info() is used; a cast keeps the fake to what the code really calls.
      { info } as unknown as PinoLogger,
    );
  });

  it('creates the key for the tenant from the session, and logs it without the key', async () => {
    const { apiKey, key } = await service.create(tenant, 'production server');

    expect(apiKey.organizationId).toBe(tenant.organizationId);
    expect(info).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(info.mock.calls)).not.toContain(key);
  });

  it('logs a revocation once, when it happens, not again on a repeated click', async () => {
    const { apiKey } = await service.create(tenant, 'production server');
    info.mockClear();

    const first = await service.revoke(tenant, apiKey.id);
    const second = await service.revoke(tenant, apiKey.id);

    expect([first, second]).toEqual(['revoked', 'alreadyRevoked']);
    expect(info).toHaveBeenCalledTimes(1);
  });
});
