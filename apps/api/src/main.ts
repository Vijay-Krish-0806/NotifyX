/**
 * Entry point. Order matters:
 *   1. Validate config (fail fast: bad config means the process never starts).
 *   2. Only then build the Nest app with the valid config.
 *   3. Attach the JSON logger, enable graceful shutdown, start listening.
 *
 * Why validate before Nest starts, rather than inside a Nest provider? If the framework boots
 * first, its own startup can already use a bad value (from step 4, opening a database pool
 * from a missing URL), and the error you see is the framework's confusing one, not ours.
 */
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { pino } from 'pino';
import { AppModule } from './app.module.js';
import { type AppConfig, parseConfig } from './config/config.schema.js';
import { buildCorsOptions } from './http/cors.js';

async function bootstrap(config: AppConfig): Promise<void> {
  // bufferLogs: Nest writes its own startup messages ("Mapped {/health/live, GET} route")
  // before our logger is attached. Buffering holds them until useLogger() below, so they
  // come out through pino as JSON too, instead of a mix of JSON and plain text.
  //
  // NestApplicationContextOptions is declared as a class but holds only optional data fields;
  // Nest's documented usage is a plain object literal, so the class-instance rule does not apply.
  // `cors`: which browser origins may read our responses (see src/http/cors.ts).
  // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment
  const app = await NestFactory.create(AppModule.register(config), {
    bufferLogs: true,
    cors: buildCorsOptions(config),
  });
  app.useLogger(app.get(Logger));

  // Graceful shutdown. On a deploy, the orchestrator sends SIGTERM and waits a grace period
  // (30s by default in Kubernetes) before a SIGKILL, which cannot be caught. With this
  // enabled, Nest stops accepting connections, lets in-flight requests finish, and runs
  // the modules' shutdown hooks (later: close Kafka, Redis, Postgres) before exiting.
  // Without it, every deploy would cut off requests mid-flight.
  //
  // The process then exits with code 143 (128 + signal 15, SIGTERM), which orchestrators read
  // as "stopped normally". Code 137 (128 + 9, SIGKILL) would mean "killed": shutdown too slow.
  app.enableShutdownHooks();

  await app.listen(config.api.port);
}

const parsed = parseConfig(process.env);
if (parsed.success) {
  // Top-level await works because this package is an ES module ("type": "module"). If
  // bootstrap throws, the rejection is unhandled and Node exits with code 1, which is what
  // we want for a startup failure.
  await bootstrap(parsed.config);
} else {
  // Fail fast. A standalone pino logger is used because Nest (and its logger) never started.
  // The output is still one JSON line, e.g.
  //   {"level":60,"issues":["NODE_ENV: Invalid option: ..."],"msg":"Invalid configuration, ..."}
  // Level 60 is "fatal" in pino's numeric levels (trace 10, debug 20, info 30, warn 40,
  // error 50, fatal 60).
  pino({ name: 'notifyx-api' }).fatal(
    { issues: parsed.issues },
    'Invalid configuration, refusing to start',
  );
  // exitCode instead of process.exit(): Node finishes writing pending output (the log line
  // above) and then exits with 1, the conventional "application error" code. A crash loop
  // with exit 1 right after a deploy usually means configuration.
  process.exitCode = 1;
}
