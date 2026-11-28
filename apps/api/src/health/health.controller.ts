import { Controller, Get } from '@nestjs/common';

export const LIVENESS_PATH = '/health/live';

export interface LivenessResponse {
  readonly status: 'ok';
}

@Controller('health')
export class HealthController {
  /**
   * Liveness: "is this process able to answer at all?" It checks nothing external.
   * If it checked Postgres, a database outage would make the orchestrator restart every
   * healthy API instance at once, which fixes nothing. Dependencies belong in readiness.
   */
  @Get('live')
  live(): LivenessResponse {
    return { status: 'ok' };
  }
}
