/**
 * Keeps api_keys.last_used_at roughly current without slowing /v1/* requests.
 *
 * The problem: the dashboard shows "last used" so a customer can spot keys nobody uses anymore
 * (and revoke them). Writing it on every request would add a database write, and a lock on the
 * key's row, to every API call; a customer sending 500 requests a second with one key would
 * queue them all on that one row.
 *
 * The approach (decided for step 3b):
 * 1. Throttle: write at most once per key per WRITE_INTERVAL in this process. A note in memory
 *    (key ID -> when we last wrote) answers "written recently?" without a query. The column is
 *    therefore accurate to about a minute, which is all "last used" needs. Only keys that
 *    passed authentication get a note, so the map holds at most one entry per real key: junk
 *    requests cannot grow it.
 * 2. Do not make the request wait: the authenticator calls record() without awaiting it, so the
 *    write runs alongside the request instead of before it.
 * 3. A failed write is logged and forgotten, never thrown: losing one "last used" update must
 *    not turn a valid API call into an error. Postgres remains the only record (hard rule 1);
 *    memory holds only "when did THIS process last write", which is safe to lose on restart.
 *
 * With several API processes, each writes at most once a minute per key, and the repository's
 * "only if later" condition keeps their out-of-order writes from moving the time backwards.
 */
import { Inject, Injectable } from '@nestjs/common';
import { type ApiKeyId, type Clock, type UnitOfWork } from '@notifyx/core';
import { CLOCK, UNIT_OF_WORK } from '@notifyx/infrastructure';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';

const WRITE_INTERVAL_MS = 60_000;

@Injectable()
export class LastUsedRecorder {
  /** Key ID -> when this process last wrote (or started writing) its last_used_at. */
  private readonly lastWrittenAt = new Map<ApiKeyId, number>();

  constructor(
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    @InjectPinoLogger(LastUsedRecorder.name) private readonly logger: PinoLogger,
  ) {}

  /**
   * Notes that the key was just used. Returns the write's promise, which never rejects, only so
   * tests can wait for it; request code does not await it.
   */
  record(apiKeyId: ApiKeyId): Promise<void> {
    const now = this.clock.now();
    const previous = this.lastWrittenAt.get(apiKeyId);
    if (previous !== undefined && now.getTime() - previous < WRITE_INTERVAL_MS) {
      return Promise.resolve();
    }
    // Noted BEFORE the write starts: a burst of requests arriving together must produce one
    // write, not one per request while the first is still in flight.
    this.lastWrittenAt.set(apiKeyId, now.getTime());
    return this.write(apiKeyId, now);
  }

  private async write(apiKeyId: ApiKeyId, at: Date): Promise<void> {
    try {
      await this.unitOfWork.run(({ apiKeys }) => apiKeys.recordLastUsed(apiKeyId, at));
    } catch (error) {
      // Forget the note, so the next request tries again instead of waiting out the interval.
      if (this.lastWrittenAt.get(apiKeyId) === at.getTime()) this.lastWrittenAt.delete(apiKeyId);
      this.logger.warn({ err: error, apiKeyId }, 'Could not record API key use');
    }
  }
}
