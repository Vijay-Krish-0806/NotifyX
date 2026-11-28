import { Module } from '@nestjs/common';
import { HealthController } from './health.controller.js';

/**
 * A Nest module groups related controllers and providers into one unit. The class body is
 * empty on purpose: the @Module() decorator carries all the information. Step 4 adds the
 * readiness checks here.
 */
@Module({ controllers: [HealthController] })
export class HealthModule {}
