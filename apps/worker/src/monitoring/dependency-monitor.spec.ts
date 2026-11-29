/**
 * Unit tests for the monitor's rules: check at boot, log only on change of state, bound each
 * check by a timeout, stop cleanly. Fake timers make "30 seconds later" instant and exact.
 */
import type { KafkaAdminClient, PostgresClient } from '@notifyx/infrastructure';
import type { PinoLogger } from 'nestjs-pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkerConfig } from '../config/config.schema.js';
import { CHECK_TIMEOUT_MS, DependencyMonitor } from './dependency-monitor.js';

const INTERVAL_MS = 30_000;
const CONFIG: WorkerConfig = {
  nodeEnv: 'test',
  log: { level: 'silent' },
  database: { url: 'postgresql://test:test@127.0.0.1:1/test' },
  kafka: { brokers: ['127.0.0.1:1'] },
  monitor: { intervalMs: INTERVAL_MS },
};

const up = (): Promise<void> => Promise.resolve();
const down = (): Promise<void> => Promise.reject(new Error('connect ECONNREFUSED'));
const hangs = (): Promise<void> => new Promise<void>(() => undefined);

describe('DependencyMonitor', () => {
  let postgres: { ping: () => Promise<void> };
  let kafka: { ping: () => Promise<void> };
  let logger: { info: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn> };
  let monitor: DependencyMonitor;

  // The log messages written so far, in order, as [level, message].
  const logged = (): [string, unknown][] => [
    ...logger.info.mock.calls.map((call): [string, unknown] => ['info', call[1] ?? call[0]]),
    ...logger.warn.mock.calls.map((call): [string, unknown] => ['warn', call[1]]),
  ];

  beforeEach(() => {
    vi.useFakeTimers();
    postgres = { ping: vi.fn(up) };
    kafka = { ping: vi.fn(up) };
    logger = { info: vi.fn(), warn: vi.fn() };
    // The monitor only calls ping() and info()/warn(), so these small fakes stand in for the
    // real classes; the casts tell TypeScript to accept them in those positions.
    monitor = new DependencyMonitor(
      CONFIG,
      postgres as unknown as PostgresClient,
      kafka as unknown as KafkaAdminClient,
      logger as unknown as PinoLogger,
    );
  });

  afterEach(async () => {
    await monitor.onModuleDestroy();
    vi.useRealTimers();
  });

  it('checks every dependency right away at boot and logs each as reachable', async () => {
    monitor.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(0);

    expect(postgres.ping).toHaveBeenCalledTimes(1);
    expect(kafka.ping).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith({ dependency: 'postgres' }, 'Dependency reachable');
    expect(logger.info).toHaveBeenCalledWith({ dependency: 'kafka' }, 'Dependency reachable');
  });

  it('checks again every interval', async () => {
    monitor.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(INTERVAL_MS * 3);

    // Boot check plus one per interval.
    expect(postgres.ping).toHaveBeenCalledTimes(4);
  });

  it('logs an outage once, not on every check, and logs the recovery', async () => {
    monitor.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(0);
    logger.info.mockClear();

    kafka.ping = down;
    await vi.advanceTimersByTimeAsync(INTERVAL_MS * 5); // five checks while Kafka is down
    kafka.ping = up;
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);

    expect(logged()).toEqual([
      ['info', 'Dependency recovered'],
      ['warn', 'Dependency became unreachable'],
    ]);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('reports a dependency that is down at boot as unreachable at startup', async () => {
    postgres.ping = down;

    monitor.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(0);

    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ dependency: 'postgres' }),
      'Dependency unreachable at startup',
    );
  });

  it('treats a check that never answers as down after the timeout', async () => {
    kafka.ping = hangs;

    monitor.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS);

    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ dependency: 'kafka' }),
      'Dependency unreachable at startup',
    );
  });

  it('stops checking once shutdown begins', async () => {
    monitor.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(0);

    await monitor.onModuleDestroy();
    await vi.advanceTimersByTimeAsync(INTERVAL_MS * 3);

    expect(postgres.ping).toHaveBeenCalledTimes(1);
  });
});
