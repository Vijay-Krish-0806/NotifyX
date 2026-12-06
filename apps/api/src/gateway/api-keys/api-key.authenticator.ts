/**
 * The API key strategy for /v1/* routes: reads `Authorization: Bearer nx_live_…` and turns a
 * valid, unrevoked key into its organization's TenantContext.
 *
 * The check, cheapest first:
 *   1. Shape and checksum (api-key-format.ts). A typo, a truncated paste or random junk stops
 *      here, without a database query.
 *   2. Find the row by PREFIX: one lookup on a unique index. The prefix is not secret, so finding
 *      a row proves nothing yet.
 *   3. Compare the SHA-256 of the presented key with the stored hash, in constant time. This is
 *      the actual proof: only someone holding the secret produces a matching hash.
 *   4. Refuse a revoked key.
 * Every failure is the same 401: telling "no such key" from "wrong secret" or "revoked" would
 * help someone probing with stolen or guessed keys.
 *
 * Why constant time (crypto.timingSafeEqual) when the values are hashes: an ordinary comparison
 * stops at the first differing byte, so its duration says how many leading bytes matched. Here
 * that would leak bytes of the HASH of the attacker's own guess, which is close to useless
 * against SHA-256. Constant time removes even that, costs nothing, and keeps the rule simple:
 * secrets and their hashes are never compared with ===.
 */
import { timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { type ApiKey, type UnitOfWork } from '@notifyx/core';
import { UNIT_OF_WORK } from '@notifyx/infrastructure';
import type { Request } from 'express';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import type { AuthenticationResult, Authenticator } from '../authenticator.js';
import { readBearerToken } from '../bearer-token.js';
import { hashApiKey, parseApiKey } from './api-key-format.js';
import { LastUsedRecorder } from './last-used-recorder.js';

@Injectable()
export class ApiKeyAuthenticator implements Authenticator {
  /** Sent in `WWW-Authenticate` with every 401 from a /v1/* route (RFC 6750 section 3). */
  readonly challenge = 'Bearer realm="notifyx-api"';

  constructor(
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    private readonly lastUsed: LastUsedRecorder,
    @InjectPinoLogger(ApiKeyAuthenticator.name) private readonly logger: PinoLogger,
  ) {}

  async authenticate(request: Request): Promise<AuthenticationResult> {
    const presented = readBearerToken(request);
    const parsed = presented === undefined ? undefined : parseApiKey(presented);
    if (presented === undefined || parsed === undefined) return { authenticated: false };

    const key = await this.unitOfWork.run(({ apiKeys }) => apiKeys.findByPrefix(parsed.keyPrefix));
    if (key === undefined || !hashMatches(key, presented)) return { authenticated: false };

    if (key.revokedAt !== undefined) {
      // Reached only with the right secret, so this really is the revoked key: either a server
      // the customer forgot to update, or someone using a leaked key. Worth a look either way.
      this.logger.warn(
        { apiKeyId: key.id, organizationId: key.organizationId },
        'Revoked API key used',
      );
      return { authenticated: false };
    }

    // Not awaited on purpose (see last-used-recorder.ts): the request does not wait for it.
    void this.lastUsed.record(key.id);
    return {
      authenticated: true,
      tenant: { organizationId: key.organizationId, actor: { kind: 'apiKey', apiKeyId: key.id } },
    };
  }
}

function hashMatches(key: ApiKey, presented: string): boolean {
  const stored = Buffer.from(key.keyHash, 'base64url');
  const computed = Buffer.from(hashApiKey(presented), 'base64url');
  // timingSafeEqual throws on different lengths. Both are 32-byte SHA-256 digests unless the
  // stored value is corrupt, which must read as "no match", not as a 500.
  return stored.length === computed.length && timingSafeEqual(stored, computed);
}
