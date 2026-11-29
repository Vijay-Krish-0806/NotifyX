/**
 * The API's single Redis connection (node-redis 6). Redis serves many commands over one
 * connection efficiently, so unlike Postgres there is no pool: one long-lived client is shared.
 *
 * Behaviours that matter here, checked against node-redis 6.4.0's source:
 * - connect() does not give up while Redis is unreachable: it retries with backoff (50ms,
 *   100ms, ... capped at 2s) and its promise settles only once connected. Awaiting it at boot
 *   would block startup for as long as Redis is down. So we start it without awaiting, and
 *   readiness reports "down" until it connects.
 * - After a disconnect, the same retry loop reconnects automatically.
 */
import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { createClient } from 'redis';
import {
  INFRASTRUCTURE_OPTIONS,
  type InfrastructureOptions,
  requireSection,
} from './infrastructure-options.js';
import { CONNECT_TIMEOUT_MS } from './connection-timeouts.js';

@Injectable()
export class RedisClient implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly client: ReturnType<typeof createClient>;
  // Logging on every retry would write a warning every 2 seconds for the whole outage.
  // We log state *changes* instead: once when the connection is lost, once when it is back.
  private connectionLost = false;
  private shuttingDown = false;

  constructor(
    @Inject(INFRASTRUCTURE_OPTIONS) options: InfrastructureOptions,
    @InjectPinoLogger(RedisClient.name) private readonly logger: PinoLogger,
  ) {
    const { url } = requireSection(options.redis, 'redis');
    this.client = createClient({
      url,
      socket: { connectTimeout: CONNECT_TIMEOUT_MS },
      // By default, commands sent while disconnected wait in a queue until Redis is back.
      // For a cache or rate limiter, waiting is worse than failing: the HTTP request would
      // hang. With this on, commands fail at once with ClientOfflineError, so the caller can
      // fall back, and the readiness check answers "down" immediately instead of timing out.
      disableOfflineQueue: true,
    });

    // node-redis emits 'error' on every failed connection attempt and every disconnect.
    // As with the pg pool, an 'error' event without a listener crashes the process.
    this.client.on('error', (error: unknown) => {
      if (this.connectionLost || this.shuttingDown) return;
      this.connectionLost = true;
      this.logger.warn({ err: error }, 'Redis connection lost; reconnecting in the background');
    });
    this.client.on('ready', () => {
      if (!this.connectionLost) return;
      this.connectionLost = false;
      this.logger.info('Redis connection restored');
    });
  }

  /** Runs once all modules are initialised. Starts connecting; deliberately not awaited. */
  onApplicationBootstrap(): void {
    this.client.connect().catch((error: unknown) => {
      // Rejects only when the client stops for good: closed during shutdown (expected) or a
      // reconnect strategy that gives up (we use the default, which never does).
      if (this.shuttingDown) return;
      this.logger.error({ err: error }, 'Redis client stopped trying to connect');
    });
  }

  async ping(): Promise<void> {
    await this.client.ping();
  }

  async onApplicationShutdown(): Promise<void> {
    this.shuttingDown = true;
    if (!this.client.isOpen) return;
    if (this.client.isReady) {
      // close(): wait for commands already sent, then disconnect. The polite way.
      await this.client.close();
    } else {
      // Still (re)connecting, so there is nothing to wait for: stop the retry loop now.
      this.client.destroy();
    }
  }
}
