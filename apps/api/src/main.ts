import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { pino } from 'pino';
import { AppModule } from './app.module.js';
import { type AppConfig, parseConfig } from './config/config.schema.js';

async function bootstrap(config: AppConfig): Promise<void> {
  // Hold Nest's own startup logs until the pino logger is attached, so every line is JSON.
  // NestApplicationContextOptions is declared as a class but holds only optional data fields; Nest's
  // documented usage is a plain object literal, so the class-instance rule does not apply.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment
  const app = await NestFactory.create(AppModule.register(config), { bufferLogs: true });
  app.useLogger(app.get(Logger));
  // On SIGTERM/SIGINT, stop taking connections, let in-flight requests finish, then exit.
  app.enableShutdownHooks();
  await app.listen(config.api.port);
}

const parsed = parseConfig(process.env);
if (parsed.success) {
  await bootstrap(parsed.config);
} else {
  // Fail fast: refuse to start rather than fail later inside a request.
  pino().fatal({ issues: parsed.issues }, 'Invalid configuration, refusing to start');
  process.exitCode = 1;
}
