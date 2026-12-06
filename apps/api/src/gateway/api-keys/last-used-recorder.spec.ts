import { type ApiKey, toApiKeyId, toOrganizationId } from '@notifyx/core';
import type { PinoLogger } from 'nestjs-pino';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InMemoryUnitOfWork } from '../../../test/fakes/in-memory-unit-of-work.js';
import { LastUsedRecorder } from './last-used-recorder.js';

const START = new Date('2026-12-06T10:00:00.000Z');
const SECOND = 1000;

function storedKey(id: string): ApiKey {
  return {
    id: toApiKeyId(id),
    organizationId: toOrganizationId('0193a0b0-0000-7000-8000-0000000000aa'),
    name: 'production server',
    keyPrefix: `nx_live_${id.slice(-12)}`,
    keyHash: 'unused',
    lastUsedAt: undefined,
    revokedAt: undefined,
    createdAt: START,
  };
}

describe('LastUsedRecorder', () => {
  const keyA = storedKey('0193a0b0-0000-7000-8000-00000000000a');
  const keyB = storedKey('0193a0b0-0000-7000-8000-00000000000b');
  let now: Date;
  let unitOfWork: InMemoryUnitOfWork;
  let warn: ReturnType<typeof vi.fn>;
  let recorder: LastUsedRecorder;

  beforeEach(() => {
    now = START;
    unitOfWork = new InMemoryUnitOfWork();
    unitOfWork.apiKeys.set(keyA.id, keyA);
    unitOfWork.apiKeys.set(keyB.id, keyB);
    warn = vi.fn();
    recorder = new LastUsedRecorder(
      unitOfWork,
      { now: () => now },
      // Only warn() is used; a cast keeps the fake to what the code really calls.
      { warn } as unknown as PinoLogger,
    );
  });

  const lastUsed = (key: ApiKey) => unitOfWork.apiKeys.get(key.id)?.lastUsedAt;
  const advance = (milliseconds: number) => {
    now = new Date(now.getTime() + milliseconds);
  };

  it('writes the first use of a key', async () => {
    await recorder.record(keyA.id);

    expect(lastUsed(keyA)).toEqual(START);
  });

  it('skips the database for further uses within a minute', async () => {
    await recorder.record(keyA.id);
    const run = vi.spyOn(unitOfWork, 'run');
    advance(59 * SECOND);

    await recorder.record(keyA.id);

    expect(run).not.toHaveBeenCalled();
    expect(lastUsed(keyA)).toEqual(START);
  });

  it('writes again once a minute has passed', async () => {
    await recorder.record(keyA.id);
    advance(60 * SECOND);

    await recorder.record(keyA.id);

    expect(lastUsed(keyA)).toEqual(now);
  });

  it('throttles each key on its own', async () => {
    await recorder.record(keyA.id);
    advance(SECOND);

    await recorder.record(keyB.id);

    expect(lastUsed(keyB)).toEqual(now);
  });

  it('turns a burst of simultaneous requests into one write', async () => {
    const run = vi.spyOn(unitOfWork, 'run');

    await Promise.all([
      recorder.record(keyA.id),
      recorder.record(keyA.id),
      recorder.record(keyA.id),
    ]);

    expect(run).toHaveBeenCalledTimes(1);
  });

  it('logs a failed write instead of throwing, and retries on the next use', async () => {
    vi.spyOn(unitOfWork, 'run').mockRejectedValueOnce(new Error('connection lost'));

    await expect(recorder.record(keyA.id)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);

    advance(SECOND);
    await recorder.record(keyA.id);

    expect(lastUsed(keyA)).toEqual(now);
  });
});
