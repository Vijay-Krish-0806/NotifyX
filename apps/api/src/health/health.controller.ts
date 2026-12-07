/**
 * Health endpoints: how Docker, Kubernetes or a load balancer ask "how is this instance?".
 *
 * There are two different questions, and each answer triggers a different action:
 *
 *   Liveness  "Is the process alive and able to answer?"   fail -> the process is RESTARTED
 *   Readiness "Can it serve real traffic right now?"       fail -> traffic STOPS, no restart
 *
 * Rule of thumb: liveness should fail only when restarting the process would fix it (a
 * deadlock, a wedged event loop). A restart does not fix "the database is down": a fresh
 * process finds the database just as down. So dependencies are checked in readiness only.
 */
import { Controller, Get, UseFilters } from '@nestjs/common';
import { HealthCheck, type HealthCheckResult, HealthCheckService } from '@nestjs/terminus';
import { KafkaAdminClient, PostgresClient, RedisClient } from '@notifyx/infrastructure';
import { Public } from '../gateway/auth-strategy.js';
import { DependencyChecks } from './dependency-checks.js';
import { HealthCheckFailureFilter } from './health-check-failure.filter.js';

// Shared with the logger config, which skips request logs for probe paths.
export const LIVENESS_PATH = '/health/live';
export const READINESS_PATH = '/health/ready';

export interface LivenessResponse {
  readonly status: 'ok';
}

// @Controller('health') + @Get('live') maps a method to GET /health/live.
// @Public(): probes come from Docker, Kubernetes or a load balancer, which hold no credential.
@Public()
@Controller('health')
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly dependencies: DependencyChecks,
    private readonly postgres: PostgresClient,
    private readonly redis: RedisClient,
    private readonly kafka: KafkaAdminClient,
  ) {}

  /**
   * Checks nothing external, on purpose. If this ran `SELECT 1` against Postgres, a
   * 20-second database failover would fail liveness on every API instance at the same time.
   * The orchestrator would then restart them all together, they would all reconnect at once,
   * and a short blip would become a full outage that we caused ourselves.
   */
  @Get('live')
  live(): LivenessResponse {
    return { status: 'ok' };
  }

  /**
   * Readiness: can this instance do its job right now?
   *
   *   Postgres  critical  It is the source of truth (hard rule 1): without it the API can
   *                       neither accept nor read anything.          down -> 503
   *   Redis     critical  Rate limiting and idempotency (M7) need it; without them the
   *                       gateway cannot safely accept requests.     down -> 503
   *   Kafka     reported  The API never publishes to Kafka directly: from M5 it writes an
   *                       outbox row in Postgres, and a relay publishes later. So the API can
   *                       keep accepting work while Kafka is down.   down -> 200 "degraded"
   *
   * Response codes (Terminus): all up -> 200 "ok"; only Kafka down -> 200 "degraded";
   * Postgres or Redis down -> 503 "error"; after SIGTERM -> 503 "shutting_down".
   *
   * Why "degraded" still returns 200: a 503 would take every instance out of the load
   * balancer at once when Kafka fails, turning a delay in background delivery into a full
   * API outage. The status is still visible to dashboards and alerts.
   *
   * @HealthCheck() adds "Cache-Control: no-cache", so no proxy serves a stale answer.
   */
  @Get('ready')
  @HealthCheck()
  // A 503 keeps Terminus's body instead of becoming problem+json: see the filter's file.
  @UseFilters(HealthCheckFailureFilter)
  ready(): Promise<HealthCheckResult> {
    return this.health.check([
      this.dependencies.check('postgres', () => this.postgres.ping()),
      this.dependencies.check('redis', () => this.redis.ping()),
      this.dependencies.check('kafka', () => this.kafka.ping()).degradedOnFailure(),
    ]);
  }
}
