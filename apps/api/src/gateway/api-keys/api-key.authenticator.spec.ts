import { type ApiKey, toApiKeyId, toOrganizationId } from '@notifyx/core';
import type { Request } from 'express';
import type { PinoLogger } from 'nestjs-pino';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InMemoryUnitOfWork } from '../../../test/fakes/in-memory-unit-of-work.js';
import { generateApiKey, hashApiKey } from './api-key-format.js';
import { ApiKeyAuthenticator } from './api-key.authenticator.js';
import type { LastUsedRecorder } from './last-used-recorder.js';

const CREATED = new Date('2026-12-06T10:00:00.000Z');
const ORGANIZATION = toOrganizationId('0193a0b0-0000-7000-8000-0000000000aa');

/**
 * Just enough of an Express request: the authenticator reads only the Authorization header.
 * Cast through unknown on purpose: a real Request is a socket-backed class instance, and this
 * test depends on the authenticator touching nothing but `headers`.
 */
const requestWith = (authorization?: string): Request =>
  ({ headers: authorization === undefined ? {} : { authorization } }) as unknown as Request;

describe('ApiKeyAuthenticator', () => {
  let unitOfWork: InMemoryUnitOfWork;
  let record: ReturnType<typeof vi.fn>;
  let warn: ReturnType<typeof vi.fn>;
  let authenticator: ApiKeyAuthenticator;
  let key: string;
  let stored: ApiKey;

  beforeEach(() => {
    unitOfWork = new InMemoryUnitOfWork();
    record = vi.fn(() => Promise.resolve());
    warn = vi.fn();
    authenticator = new ApiKeyAuthenticator(
      unitOfWork,
      { record } as unknown as LastUsedRecorder,
      { warn } as unknown as PinoLogger,
    );

    const generated = generateApiKey();
    key = generated.key;
    stored = {
      id: toApiKeyId('0193a0b0-0000-7000-8000-00000000000a'),
      organizationId: ORGANIZATION,
      name: 'production server',
      keyPrefix: generated.keyPrefix,
      keyHash: generated.keyHash,
      lastUsedAt: undefined,
      revokedAt: undefined,
      createdAt: CREATED,
    };
    unitOfWork.apiKeys.set(stored.id, stored);
  });

  it('turns a valid key into its organization’s tenant, with the key as the actor', async () => {
    const result = await authenticator.authenticate(requestWith(`Bearer ${key}`));

    expect(result).toEqual({
      authenticated: true,
      tenant: { organizationId: ORGANIZATION, actor: { kind: 'apiKey', apiKeyId: stored.id } },
    });
  });

  it('records the use, without the request waiting for it', async () => {
    await authenticator.authenticate(requestWith(`Bearer ${key}`));

    expect(record).toHaveBeenCalledWith(stored.id);
  });

  it('refuses the right prefix with the wrong secret', async () => {
    // Same prefix, but the row holds the hash of a DIFFERENT key: someone who learned the
    // prefix (it is shown in the dashboard) and built a well-formed key around it.
    unitOfWork.apiKeys.set(stored.id, { ...stored, keyHash: hashApiKey(generateApiKey().key) });

    const result = await authenticator.authenticate(requestWith(`Bearer ${key}`));

    expect(result).toEqual({ authenticated: false });
    expect(record).not.toHaveBeenCalled();
  });

  it('refuses a revoked key and logs it as a warning, without the key', async () => {
    unitOfWork.apiKeys.set(stored.id, { ...stored, revokedAt: CREATED });

    const result = await authenticator.authenticate(requestWith(`Bearer ${key}`));

    expect(result).toEqual({ authenticated: false });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(key);
    expect(record).not.toHaveBeenCalled();
  });

  it('refuses a well-formed key whose prefix nobody has', async () => {
    const result = await authenticator.authenticate(requestWith(`Bearer ${generateApiKey().key}`));

    expect(result).toEqual({ authenticated: false });
  });

  it('treats a corrupt stored hash as no match, not as an error', async () => {
    unitOfWork.apiKeys.set(stored.id, { ...stored, keyHash: 'short' });

    const result = await authenticator.authenticate(requestWith(`Bearer ${key}`));

    expect(result).toEqual({ authenticated: false });
  });

  // Each case builds its header from the key: the table itself is evaluated when the file loads,
  // before beforeEach has generated one.
  it.each<[string, (validKey: string) => string | undefined]>([
    ['no Authorization header', () => undefined],
    ['another scheme', (validKey) => `Basic ${validKey}`],
    [
      'a typo in the key (checksum)',
      (validKey) =>
        `Bearer ${validKey.slice(0, 30)}${validKey[30] === 'a' ? 'b' : 'a'}${validKey.slice(31)}`,
    ],
    ['an access token instead of a key', () => 'Bearer aaa.bbb.ccc'],
  ])('refuses %s without a database query', async (_case, header) => {
    const run = vi.spyOn(unitOfWork, 'run');

    const result = await authenticator.authenticate(requestWith(header(key)));

    expect(result).toEqual({ authenticated: false });
    expect(run).not.toHaveBeenCalled();
  });
});
