/**
 * Builds the real AppModule for tests, with the three infrastructure clients and the database
 * (Unit of Work) replaced by fakes. Everything else (routing, Terminus, logging, request IDs,
 * the auth guard) is the production code.
 *
 * Why fakes here: these tests check OUR rules (which dependency is critical, what a failure
 * response contains, timeouts), and each case needs a dependency to be up, down or hanging
 * on demand. Real services can't do that quickly or reliably. Talking to real Postgres,
 * Redis and Kafka is covered by the manual "Prove it" run now, and by Testcontainers from M2.
 */
import type { INestApplication, Type } from '@nestjs/common';
import { type TestingModule, Test } from '@nestjs/testing';
import { Logger } from 'nestjs-pino';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import type { AppConfig } from '../src/config/config.schema.js';
import {
  API_KEY_AUTHENTICATOR,
  type Authenticator,
  SESSION_AUTHENTICATOR,
} from '../src/gateway/authenticator.js';
import { buildCorsOptions } from '../src/http/cors.js';
import {
  Argon2idPasswordHasher,
  KafkaAdminClient,
  PASSWORD_HASHER,
  PostgresClient,
  PROVIDER_RESOLVER,
  RedisClient,
  UNIT_OF_WORK,
} from '@notifyx/infrastructure';
import { FakeProviderResolver } from './fakes/fake-provider-resolver.js';
import { InMemoryUnitOfWork } from './fakes/in-memory-unit-of-work.js';

export const TEST_CONFIG: AppConfig = {
  nodeEnv: 'test',
  api: { port: 0 },
  log: { level: 'silent' },
  // Never contacted: the clients that would use these are replaced below.
  database: { url: 'postgresql://test:test@127.0.0.1:1/test' },
  redis: { url: 'redis://127.0.0.1:1' },
  kafka: { brokers: ['127.0.0.1:1'] },
  dashboard: { origin: 'http://127.0.0.1:3001' },
  shutdown: { drainMs: 0 },
  // A fixed test-only secret: tests can sign their own tokens with it (a forged or expired one).
  auth: {
    jwtSecret: 'test-only-jwt-secret-at-least-32-bytes',
    accessTokenTtlSeconds: 900,
    refreshTokenTtlDays: 30,
  },
  // A fixed test-only key (bytes 0..31). The in-memory app never decrypts (its resolver is a
  // fake); the Postgres app does, but its tenants have no provider configs.
  providers: { configKey: new Uint8Array(Array.from({ length: 32 }, (_, index) => index)) },
};

/** A stand-in for one client. Tests swap `ping` to make the dependency up, down or slow. */
export interface FakeDependency {
  ping: () => Promise<void>;
}

export interface TestApp {
  readonly app: INestApplication<App>;
  readonly postgres: FakeDependency;
  readonly redis: FakeDependency;
  readonly kafka: FakeDependency;
  /** The storage behind the app: tests can look at what was written. */
  readonly unitOfWork: InMemoryUnitOfWork;
  /** Stands in for provider_configs and the real adapters: tests choose each channel's outcome. */
  readonly providers: FakeProviderResolver;
}

const healthy = (): FakeDependency => ({ ping: () => Promise.resolve() });

export interface TestAppOptions {
  /** SHUTDOWN_DRAIN_MS for this app; 0 (no drain) unless a test is about shutdown. */
  readonly shutdownDrainMs?: number;
  /** Extra controllers, for tests that need routes the app does not have yet. */
  readonly controllers?: Type[];
  /**
   * Stand-ins for the gateway's authenticators. Left out, the real ones run: Bearer access tokens
   * for sessions, API keys (checked against the in-memory storage) for /v1/*.
   */
  readonly sessionAuthenticator?: Authenticator;
  readonly apiKeyAuthenticator?: Authenticator;
}

export async function createTestApp(options: TestAppOptions = {}): Promise<TestApp> {
  const postgres = healthy();
  const redis = healthy();
  const kafka = healthy();
  const unitOfWork = new InMemoryUnitOfWork();
  const providers = new FakeProviderResolver();
  const config: AppConfig = {
    ...TEST_CONFIG,
    shutdown: { drainMs: options.shutdownDrainMs ?? TEST_CONFIG.shutdown.drainMs },
  };

  let builder = Test.createTestingModule({
    imports: [AppModule.register(config)],
    controllers: options.controllers ?? [],
  })
    .overrideProvider(PostgresClient)
    .useValue(postgres)
    .overrideProvider(RedisClient)
    .useValue(redis)
    .overrideProvider(KafkaAdminClient)
    .useValue(kafka)
    // In memory instead of Postgres, so `pnpm test` needs no Docker and no test can touch a
    // real database by accident.
    .overrideProvider(UNIT_OF_WORK)
    .useValue(unitOfWork)
    // No SMTP server and no provider_configs table: the resolver is the seam.
    .overrideProvider(PROVIDER_RESOLVER)
    .useValue(providers)
    // Real argon2id at the smallest cost: the production cost adds ~30 ms per hash.
    .overrideProvider(PASSWORD_HASHER)
    .useValue(new Argon2idPasswordHasher({ memoryKib: 8, passes: 1, parallelism: 1 }));

  if (options.sessionAuthenticator !== undefined) {
    builder = builder
      .overrideProvider(SESSION_AUTHENTICATOR)
      .useValue(options.sessionAuthenticator);
  }
  if (options.apiKeyAuthenticator !== undefined) {
    builder = builder.overrideProvider(API_KEY_AUTHENTICATOR).useValue(options.apiKeyAuthenticator);
  }
  const app = await startApp(await builder.compile(), config);

  return { app, postgres, redis, kafka, unitOfWork, providers };
}

/**
 * The real AppModule on a REAL Postgres database (a fresh copy per test file, see
 * createTestDatabase in @notifyx/infrastructure/testing): the production repositories, the
 * production Unit of Work, the production queries. For the integration tests, where the point is
 * what the SQL really does, such as the tenant filter in every query.
 *
 * Only what these tests never reach is replaced: Redis and Kafka (pinged by /health/ready alone),
 * and argon2id's cost (kept real, made cheap).
 */
export async function createPostgresTestApp(databaseUrl: string): Promise<INestApplication<App>> {
  const config: AppConfig = { ...TEST_CONFIG, database: { url: databaseUrl } };
  const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(config)] })
    .overrideProvider(RedisClient)
    .useValue(healthy())
    .overrideProvider(KafkaAdminClient)
    .useValue(healthy())
    .overrideProvider(PASSWORD_HASHER)
    .useValue(new Argon2idPasswordHasher({ memoryKib: 8, passes: 1, parallelism: 1 }))
    .compile();
  return startApp(moduleRef, config);
}

/** What main.ts does around the module: logger, CORS with the production options, init. */
async function startApp(
  moduleRef: TestingModule,
  config: AppConfig,
): Promise<INestApplication<App>> {
  // Same CORS options as main.ts, so the CORS tests check the production settings.
  // Options class has only optional data fields; a literal is Nest's documented usage.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment
  const app = moduleRef.createNestApplication<INestApplication<App>>({
    bufferLogs: true,
    cors: buildCorsOptions(config),
  });
  app.useLogger(app.get(Logger));
  await app.init();
  return app;
}

/**
 * An error body minus its requestId. Tests that prove two failures are indistinguishable (wrong
 * password vs unknown email) compare these: the request ID differs on every request by design,
 * and everything else must be identical.
 */
export function withoutRequestId(body: unknown): unknown {
  if (typeof body !== 'object' || body === null) return body;
  const copy: Record<string, unknown> = { ...body };
  delete copy.requestId;
  return copy;
}
