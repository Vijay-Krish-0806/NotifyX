/**
 * The API's single Postgres connection pool.
 *
 * Why a pool: opening a Postgres connection costs a TCP handshake, authentication and a server
 * process (Postgres starts one process per connection). Doing that per query would be slow and
 * could exhaust the server's connection limit. A pool keeps a few connections open and lends
 * one to each query. It is created ONCE for the whole process and shared; never create a pool
 * per request or per health check.
 *
 * node-postgres creates connections lazily: `new Pool()` does not connect. So the API starts
 * even if Postgres is down, and the first query (or readiness check) finds out.
 *
 * In M2 the Prisma repositories join this package behind ports, and Prisma 7's adapter
 * (@prisma/adapter-pg) runs on this same `pg` driver.
 */
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import pg from 'pg';
import {
  INFRASTRUCTURE_OPTIONS,
  type InfrastructureOptions,
  requireSection,
} from './infrastructure-options.js';
import { CONNECT_TIMEOUT_MS } from './connection-timeouts.js';

@Injectable()
export class PostgresClient implements OnApplicationShutdown {
  private readonly pool: pg.Pool;

  constructor(
    @Inject(INFRASTRUCTURE_OPTIONS) options: InfrastructureOptions,
    @InjectPinoLogger(PostgresClient.name) private readonly logger: PinoLogger,
  ) {
    const { url } = requireSection(options.postgres, 'postgres');
    this.pool = new pg.Pool({
      connectionString: url,
      connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    });

    // Required, not optional. A connection sitting idle in the pool can break (the database
    // restarts, a network device drops it). The pool reports that as an 'error' event, and an
    // EventEmitter 'error' with no listener crashes the whole Node process. With a listener,
    // the pool discards the broken connection and opens a new one when needed.
    this.pool.on('error', (error) => {
      this.logger.warn({ err: error }, 'Idle Postgres connection failed and was discarded');
    });
  }

  /** The cheapest real round trip: proves we can get a connection and run a statement. */
  async ping(): Promise<void> {
    await this.pool.query('SELECT 1');
  }

  /**
   * onApplicationShutdown runs last in Nest's shutdown, after the HTTP server has stopped and
   * in-flight requests have finished, so no request loses its connection mid-query.
   * pool.end() waits for checked-out connections to return, then closes them all.
   */
  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
