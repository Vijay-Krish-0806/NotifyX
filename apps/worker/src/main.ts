/**
 * Worker entry point. Same order as the API's main.ts:
 *   1. Validate config (fail fast: bad config means the process never starts).
 *   2. Build the Nest app with the valid config.
 *   3. Attach the JSON logger and enable graceful shutdown.
 *
 * The difference: createApplicationContext() instead of create(). It builds the same module
 * graph, runs the same lifecycle hooks and gives the same dependency injection, but starts no
 * HTTP server and listens on no port. That is what "standalone" means: a process that does
 * background work (from M5: relay the outbox, consume Kafka) and that nobody calls.
 */
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { pino } from 'pino';
import { parseConfig, type WorkerConfig } from './config/config.schema.js';
import { WorkerModule } from './worker.module.js';

async function bootstrap(config: WorkerConfig): Promise<void> {
  // bufferLogs: hold Nest's startup lines until the pino logger is attached, so every line is
  // JSON. createApplicationContext() also runs init(), which starts the dependency monitor.
  //
  // NestApplicationContextOptions is declared as a class but holds only optional data fields;
  // Nest's documented usage is a plain object literal, so the class-instance rule does not apply.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment
  const app = await NestFactory.createApplicationContext(WorkerModule.register(config), {
    bufferLogs: true,
  });
  const logger = app.get(Logger);
  app.useLogger(logger);

  // On SIGTERM/SIGINT Nest runs the shutdown hooks in order: onModuleDestroy (the monitor
  // stops and waits for a running check), beforeApplicationShutdown, onApplicationShutdown (the
  // Postgres pool and Kafka client close). Then the process exits, 143 for SIGTERM.
  // Without this, a deploy would kill the worker mid-task with connections left open.
  app.enableShutdownHooks();

  logger.log('Worker started');
}

const parsed = parseConfig(process.env);
if (parsed.success) {
  await bootstrap(parsed.config);
} else {
  // Fail fast, exactly as in the API: one JSON line naming each bad variable, then exit 1.
  pino({ name: 'notifyx-worker' }).fatal(
    { issues: parsed.issues },
    'Invalid configuration, refusing to start',
  );
  process.exitCode = 1;
}
