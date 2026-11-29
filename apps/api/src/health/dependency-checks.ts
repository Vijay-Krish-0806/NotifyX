/**
 * Builds one readiness check per dependency, with the three rules every check must follow:
 *
 * 1. Bounded: each check has its own short timeout. A probe that hangs is worse than one that
 *    says "down": the orchestrator's own probe would time out and it learns nothing. Terminus
 *    runs all checks in parallel, so the whole endpoint answers within about one timeout.
 * 2. No leaks: the HTTP response only says "unreachable". Raw errors such as
 *    "connect ECONNREFUSED 10.0.3.7:5432" or "password authentication failed for user x"
 *    reveal hostnames, ports and usernames to anyone who can reach the endpoint.
 * 3. Still debuggable: the real error goes to the LOG, which only operators read. It is logged
 *    when a dependency goes down and when it recovers, not on every probe, so a 10-minute
 *    outage with a probe every 10 seconds is 2 log lines instead of 60.
 */
import { Injectable } from '@nestjs/common';
import { type HealthCheckAttempt, HealthIndicatorService } from '@nestjs/terminus';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';

export const READINESS_CHECK_TIMEOUT_MS = 1_000;
export const DEPENDENCY_UNREACHABLE = 'unreachable';

/** The extra field a failed check adds to the response, replacing the raw error message. */
interface SafeFailureData {
  readonly message: typeof DEPENDENCY_UNREACHABLE;
}

@Injectable()
export class DependencyChecks {
  // Which dependencies failed on their last check, so we log only on a change of state.
  private readonly failing = new Set<string>();

  constructor(
    private readonly indicators: HealthIndicatorService,
    @InjectPinoLogger(DependencyChecks.name) private readonly logger: PinoLogger,
  ) {}

  /**
   * `ping` must throw (reject) when the dependency is unusable. Terminus turns:
   *   resolved within the timeout           -> { status: 'up' }
   *   rejected, or slower than the timeout  -> { status: 'down', message: 'unreachable' }
   * The caller can add `.degradedOnFailure()` for a dependency that is not critical.
   */
  check<const TKey extends string>(
    key: TKey,
    ping: () => Promise<void>,
  ): HealthCheckAttempt<TKey, void, object, undefined, SafeFailureData> {
    return this.indicators
      .check(key)
      .attempt(async () => {
        await ping();
        this.recordRecovered(key);
      })
      .withTimeout(READINESS_CHECK_TIMEOUT_MS)
      .withFailureData((error: unknown) => {
        this.recordFailed(key, error);
        // Replaces Terminus's default `message`, which would be the raw error text.
        return { message: DEPENDENCY_UNREACHABLE } as const;
      });
  }

  private recordFailed(key: string, error: unknown): void {
    if (this.failing.has(key)) return;
    this.failing.add(key);
    this.logger.warn({ dependency: key, err: error }, 'Readiness: dependency is unreachable');
  }

  private recordRecovered(key: string): void {
    if (!this.failing.delete(key)) return;
    this.logger.info({ dependency: key }, 'Readiness: dependency recovered');
  }
}
