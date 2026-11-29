/**
 * Makes the validated worker config injectable anywhere in the worker, under the
 * WORKER_CONFIG token. Same pattern as the API's AppConfigModule: main.ts validates before Nest
 * starts, so this module only hands out a value already known to be valid.
 */
import { type DynamicModule, Global, Module } from '@nestjs/common';
import type { WorkerConfig } from './config.schema.js';

/** A Symbol, because WorkerConfig is an interface and interfaces do not exist at runtime. */
export const WORKER_CONFIG = Symbol('WORKER_CONFIG');

@Global()
@Module({})
export class WorkerConfigModule {
  static forRoot(config: WorkerConfig): DynamicModule {
    return {
      module: WorkerConfigModule,
      providers: [{ provide: WORKER_CONFIG, useValue: config }],
      exports: [WORKER_CONFIG],
    };
  }
}
