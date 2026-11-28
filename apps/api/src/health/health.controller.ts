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
 * process finds the database just as down. So dependencies are checked in readiness
 * (M1 step 4), never here.
 */
import { Controller, Get } from '@nestjs/common';

// Shared with the logger config, which skips request logs for this path.
export const LIVENESS_PATH = '/health/live';

export interface LivenessResponse {
  readonly status: 'ok';
}

// @Controller('health') + @Get('live') maps this method to GET /health/live.
@Controller('health')
export class HealthController {
  /**
   * Checks nothing external, on purpose. If this ran `SELECT 1` against Postgres, a
   * 20-second database failover would fail liveness on every API instance at the same time.
   * The orchestrator would then restart them all together, they would all reconnect at once,
   * and a short blip would become a full outage that we caused ourselves.
   *
   * If the process can run this method and send the response, it is alive. That is the
   * whole check.
   */
  @Get('live')
  live(): LivenessResponse {
    return { status: 'ok' };
  }
}
