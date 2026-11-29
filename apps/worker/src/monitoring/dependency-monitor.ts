/**
 * Checks the worker's dependencies at boot and then on a fixed interval, and logs when one
 * becomes unreachable or recovers.
 *
 * Why a worker needs this: the API has /health/ready, but the worker has no HTTP server, so
 * nothing can ask it how it is doing. Its logs are where an operator sees "the worker cannot
 * reach Kafka". From M5 the outbox relay and the consumers will report their own failures; this
 * monitor stays as the simple, always-on signal.
 *
 * Why it also keeps the worker alive: Node exits as soon as nothing is left to do (no open
 * sockets, no pending timers). Our clients connect lazily, so a worker with no work would
 * start and immediately exit. The monitor's timer is real work that keeps the event loop busy.
 * In M5 the relay's polling loop and the Kafka consumers take over that role.
 */
import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { KafkaAdminClient, PostgresClient } from '@notifyx/infrastructure';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import type { WorkerConfig } from '../config/config.schema.js';
import { WORKER_CONFIG } from '../config/worker-config.module.js';

/** Longer than a healthy round trip, short enough that one stuck check cannot stall the loop. */
export const CHECK_TIMEOUT_MS = 2_000;

interface MonitoredDependency {
  readonly name: string;
  /** Resolves when the dependency answered; rejects when it is unusable. */
  readonly ping: () => Promise<void>;
}

type DependencyState = 'up' | 'down';

@Injectable()
export class DependencyMonitor implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly dependencies: readonly MonitoredDependency[];
  private readonly intervalMs: number;
  // The last known state of each dependency, so we log only when it CHANGES. Logging every
  // check would write the same warning every 30 seconds for the whole of an outage.
  private readonly lastState = new Map<string, DependencyState>();
  private nextCheck: NodeJS.Timeout | undefined;
  private runningCheck: Promise<void> | undefined;
  private stopped = false;

  constructor(
    @Inject(WORKER_CONFIG) config: WorkerConfig,
    postgres: PostgresClient,
    kafka: KafkaAdminClient,
    @InjectPinoLogger(DependencyMonitor.name) private readonly logger: PinoLogger,
  ) {
    this.intervalMs = config.monitor.intervalMs;
    this.dependencies = [
      { name: 'postgres', ping: () => postgres.ping() },
      { name: 'kafka', ping: () => kafka.ping() },
    ];
  }

  /** Runs once every module is initialised: check right away, then keep checking. */
  onApplicationBootstrap(): void {
    this.runCheckAndScheduleNext();
  }

  /**
   * The first shutdown hook Nest calls, before onApplicationShutdown closes the clients. We stop
   * scheduling, then wait for a check that is already running, so it never runs against a pool
   * that is being closed underneath it.
   */
  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.nextCheck);
    this.logger.info('Stopping dependency monitor');
    await this.runningCheck;
  }

  /**
   * setTimeout after each check finishes, rather than setInterval: with setInterval, a slow
   * round (say Kafka taking the full timeout) could still be running when the next one starts,
   * and checks would pile up. Chaining guarantees one round at a time, `intervalMs` apart.
   */
  private runCheckAndScheduleNext(): void {
    this.runningCheck = this.checkAll().finally(() => {
      this.runningCheck = undefined;
      if (this.stopped) return;
      this.nextCheck = setTimeout(() => {
        this.runCheckAndScheduleNext();
      }, this.intervalMs);
    });
  }

  /** Checks every dependency in parallel. Never rejects: each failure is recorded instead. */
  private async checkAll(): Promise<void> {
    await Promise.all(this.dependencies.map((dependency) => this.check(dependency)));
  }

  private async check(dependency: MonitoredDependency): Promise<void> {
    try {
      await withTimeout(dependency.ping(), CHECK_TIMEOUT_MS);
      this.record(dependency.name, 'up');
    } catch (error: unknown) {
      this.record(dependency.name, 'down', error);
    }
  }

  private record(name: string, state: DependencyState, error?: unknown): void {
    const previous = this.lastState.get(name);
    if (previous === state) return;
    this.lastState.set(name, state);

    // `previous === undefined` means this is the first check since boot.
    if (state === 'up') {
      this.logger.info(
        { dependency: name },
        previous === undefined ? 'Dependency reachable' : 'Dependency recovered',
      );
    } else {
      this.logger.warn(
        { dependency: name, err: error },
        previous === undefined
          ? 'Dependency unreachable at startup'
          : 'Dependency became unreachable',
      );
    }
  }
}

/**
 * Rejects if `work` has not settled within `timeoutMs`. Without it, a host that silently drops
 * packets would leave a check pending, and with it the whole monitoring loop.
 * (It stops waiting; it cannot cancel `work`, which ends on its own client timeout.)
 */
async function withTimeout(work: Promise<void>, timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`No answer within ${String(timeoutMs)}ms`));
    }, timeoutMs);
  });
  try {
    await Promise.race([work, timeout]);
  } finally {
    // Clear the timer either way, or every successful check would leave one pending.
    clearTimeout(timer);
  }
}
