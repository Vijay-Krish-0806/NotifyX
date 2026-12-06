import {
  type Member,
  normalizeEmail,
  toMemberId,
  toOrganizationId,
  type RefreshToken,
} from '@notifyx/core';
import { UuidV7IdGenerator } from '@notifyx/infrastructure';
import type { PinoLogger } from 'nestjs-pino';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InMemoryUnitOfWork } from '../../../test/fakes/in-memory-unit-of-work.js';
import { TEST_CONFIG } from '../../../test/test-app.js';
import { RefreshTokens } from './refresh-tokens.js';

const LOGIN_TIME = new Date('2026-12-05T10:00:00.000Z');
const DAY = 86_400_000;
const TTL_DAYS = TEST_CONFIG.auth.refreshTokenTtlDays;

const member: Member = {
  id: toMemberId('0193a0b0-0000-7000-8000-000000000001'),
  organizationId: toOrganizationId('0193a0b0-0000-7000-8000-0000000000aa'),
  email: normalizeEmail('peter@initech.example'),
  passwordHash: '$argon2id$unused',
  createdAt: LOGIN_TIME,
};

describe('RefreshTokens', () => {
  let now: Date;
  let unitOfWork: InMemoryUnitOfWork;
  let warn: ReturnType<typeof vi.fn>;
  let info: ReturnType<typeof vi.fn>;
  let tokens: RefreshTokens;

  beforeEach(() => {
    now = LOGIN_TIME;
    unitOfWork = new InMemoryUnitOfWork();
    unitOfWork.membersByEmail.set(member.email, member);
    warn = vi.fn();
    info = vi.fn();
    tokens = new RefreshTokens(
      TEST_CONFIG,
      unitOfWork,
      new UuidV7IdGenerator(),
      { now: () => now },
      // Only warn() and info() are used; a cast keeps the fake to what the code really calls.
      { warn, info } as unknown as PinoLogger,
    );
  });

  const stored = (): RefreshToken[] => [...unitOfWork.refreshTokens.values()];

  it('issues 256 random bits that expire after the configured number of days', async () => {
    const issued = await tokens.startFamily(member.id);

    expect(issued.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(issued.expiresAt).toEqual(new Date(LOGIN_TIME.getTime() + TTL_DAYS * DAY));
  });

  it('stores a hash of the token, never the token', async () => {
    const issued = await tokens.startFamily(member.id);

    expect(stored()).toHaveLength(1);
    expect(stored()[0]?.tokenHash).not.toContain(issued.token);
  });

  it('trades a token for a new one in the same family, retiring the old', async () => {
    const first = await tokens.startFamily(member.id);

    const outcome = await tokens.rotate(first.token);

    expect(outcome).toMatchObject({
      kind: 'rotated',
      subject: { memberId: member.id, organizationId: member.organizationId },
    });
    const [old, next] = stored();
    expect(old?.revokedAt).toEqual(now);
    expect(next?.revokedAt).toBeUndefined();
    expect(next?.familyId).toBe(old?.familyId);
  });

  it('restarts the lifetime on every rotation (sliding expiry)', async () => {
    const first = await tokens.startFamily(member.id);
    now = new Date(LOGIN_TIME.getTime() + 20 * DAY);

    const outcome = await tokens.rotate(first.token);

    expect(outcome.kind === 'rotated' && outcome.refreshToken.expiresAt).toEqual(
      new Date(now.getTime() + TTL_DAYS * DAY),
    );
  });

  it('treats a second use of one token as theft and revokes the whole family', async () => {
    const first = await tokens.startFamily(member.id);
    const second = await tokens.rotate(first.token);

    const replay = await tokens.rotate(first.token);

    expect(replay).toEqual({ kind: 'reused' });
    expect(stored().every((token) => token.revokedAt !== undefined)).toBe(true);
    // The newest token, which the real user (or the thief) holds, no longer works either.
    const newest = second.kind === 'rotated' ? second.refreshToken.token : '';
    expect((await tokens.rotate(newest)).kind).not.toBe('rotated');
  });

  it('logs the reuse as a warning with IDs, never the token', async () => {
    const first = await tokens.startFamily(member.id);
    await tokens.rotate(first.token);

    await tokens.rotate(first.token);

    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(first.token);
  });

  it('leaves the member’s other logins alone when one family is revoked', async () => {
    const laptop = await tokens.startFamily(member.id);
    const phone = await tokens.startFamily(member.id);
    await tokens.rotate(laptop.token);
    await tokens.rotate(laptop.token);

    const phoneRefresh = await tokens.rotate(phone.token);

    expect(phoneRefresh.kind).toBe('rotated');
  });

  it('refuses an expired token without treating it as theft', async () => {
    const first = await tokens.startFamily(member.id);
    now = new Date(LOGIN_TIME.getTime() + TTL_DAYS * DAY);

    const outcome = await tokens.rotate(first.token);

    expect(outcome).toEqual({ kind: 'invalid' });
    expect(warn).not.toHaveBeenCalled();
  });

  it('refuses a well-formed token nobody issued', async () => {
    const outcome = await tokens.rotate('A'.repeat(43));

    expect(outcome).toEqual({ kind: 'invalid' });
  });

  it.each(['', 'short', 'A'.repeat(44), `${'A'.repeat(42)}!`])(
    'refuses the malformed token %j without opening a transaction',
    async (presented) => {
      const run = vi.spyOn(unitOfWork, 'run');

      const outcome = await tokens.rotate(presented);

      expect(outcome).toEqual({ kind: 'invalid' });
      expect(run).not.toHaveBeenCalled();
    },
  );

  describe('endFamily (logout)', () => {
    it('revokes every token of the login, so none of them can refresh', async () => {
      const first = await tokens.startFamily(member.id);
      const second = await tokens.rotate(first.token);
      const newest = second.kind === 'rotated' ? second.refreshToken.token : '';

      await tokens.endFamily(newest);

      expect(stored().every((token) => token.revokedAt !== undefined)).toBe(true);
      expect(await tokens.rotate(newest)).not.toMatchObject({ kind: 'rotated' });
    });

    it('leaves the member’s other logins alone', async () => {
      const laptop = await tokens.startFamily(member.id);
      const phone = await tokens.startFamily(member.id);

      await tokens.endFamily(laptop.token);

      expect((await tokens.rotate(phone.token)).kind).toBe('rotated');
    });

    it('is a normal event: logged as info with IDs, never the token, and no theft warning', async () => {
      const issued = await tokens.startFamily(member.id);

      await tokens.endFamily(issued.token);

      expect(info).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(info.mock.calls)).not.toContain(issued.token);
      expect(warn).not.toHaveBeenCalled();
    });

    it('ends nothing for a well-formed token nobody issued', async () => {
      const issued = await tokens.startFamily(member.id);

      await tokens.endFamily('A'.repeat(43));

      expect(stored()[0]?.revokedAt).toBeUndefined();
      expect((await tokens.rotate(issued.token)).kind).toBe('rotated');
    });

    it('refuses a malformed token without opening a transaction', async () => {
      const run = vi.spyOn(unitOfWork, 'run');

      await tokens.endFamily('not-a-token');

      expect(run).not.toHaveBeenCalled();
    });
  });
});
