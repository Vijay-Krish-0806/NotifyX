/**
 * A Kafka Admin client (@platformatic/kafka 2.20.0), used here only to check that the broker
 * answers. M5 adds the producer and consumer behind ports.
 *
 * How a Kafka client connects (the step 2 compose file sets this up):
 *   1. Connect to any bootstrap address from KAFKA_BROKERS.
 *   2. Ask it for cluster metadata: the list of brokers and the address each one ADVERTISES.
 *   3. Open connections to those advertised addresses for the real work.
 * So the metadata request below is exactly the first thing every Kafka client does.
 */
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { Admin } from '@platformatic/kafka';
import { APP_CONFIG } from '../config/app-config.module.js';
import type { AppConfig } from '../config/config.schema.js';
import { CONNECT_TIMEOUT_MS } from './connection-timeouts.js';

// Shows up in broker logs and metrics, so you can tell which application a connection is.
const KAFKA_CLIENT_ID = 'notifyx-api';

@Injectable()
export class KafkaAdminClient implements OnApplicationShutdown {
  private readonly admin: Admin;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    // Constructing does not connect; the first request does.
    this.admin = new Admin({
      clientId: KAFKA_CLIENT_ID,
      bootstrapBrokers: [...config.kafka.brokers],
      connectTimeout: CONNECT_TIMEOUT_MS,
    });
  }

  /**
   * Requests cluster metadata for no topics: a real broker round trip with an almost empty
   * reply. forceUpdate skips the client's metadata cache (kept 5s by default), which would
   * otherwise answer "fine" from memory after the broker died. retries: 0 because a health
   * check should report the current state, not retry until it looks healthy.
   */
  async ping(): Promise<void> {
    await this.admin.metadata({ topics: [], forceUpdate: true, retries: 0 });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.admin.close();
  }
}
