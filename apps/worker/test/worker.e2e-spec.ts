/**
 * Boots the real WorkerModule (config, logging, infrastructure wiring, monitor) with the two
 * clients replaced by fakes, then shuts it down the way SIGTERM would, and checks the order:
 * the monitor stops before the clients close, and every client is closed.
 */
import { KafkaAdminClient, PostgresClient, RedisClient } from '@notifyx/infrastructure';
import { Test } from '@nestjs/testing';
import { describe, expect, it, vi } from 'vitest';
import type { WorkerConfig } from '../src/config/config.schema.js';
import { WorkerModule } from '../src/worker.module.js';

const CONFIG: WorkerConfig = {
  nodeEnv: 'test',
  log: { level: 'silent' },
  database: { url: 'postgresql://test:test@127.0.0.1:1/test' },
  kafka: { brokers: ['127.0.0.1:1'] },
  monitor: { intervalMs: 60_000 },
};

describe('worker lifecycle', () => {
  it('boots, checks its dependencies, and closes every client on shutdown', async () => {
    const events: string[] = [];
    const fakeClient = (name: string) => ({
      ping: vi.fn(() => {
        events.push(`${name} ping`);
        return Promise.resolve();
      }),
      onApplicationShutdown: vi.fn(() => {
        events.push(`${name} closed`);
        return Promise.resolve();
      }),
    });
    const postgres = fakeClient('postgres');
    const kafka = fakeClient('kafka');

    const moduleRef = await Test.createTestingModule({ imports: [WorkerModule.register(CONFIG)] })
      .overrideProvider(PostgresClient)
      .useValue(postgres)
      .overrideProvider(KafkaAdminClient)
      .useValue(kafka)
      .compile();

    // The worker has no Redis section, so no Redis client may exist in its container.
    expect(() => moduleRef.get(RedisClient)).toThrow();

    await moduleRef.init(); // runs onApplicationBootstrap: the monitor's first check
    await vi.waitFor(() => {
      expect(postgres.ping).toHaveBeenCalled();
      expect(kafka.ping).toHaveBeenCalled();
    });

    await moduleRef.close(); // the same hooks SIGTERM triggers via enableShutdownHooks()

    expect(postgres.onApplicationShutdown).toHaveBeenCalledTimes(1);
    expect(kafka.onApplicationShutdown).toHaveBeenCalledTimes(1);
    // Both checks happened before either client closed.
    expect(events.slice(0, 2).sort()).toEqual(['kafka ping', 'postgres ping']);
    expect(events.slice(2).sort()).toEqual(['kafka closed', 'postgres closed']);
  });
});
