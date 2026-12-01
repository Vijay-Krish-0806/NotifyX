import { randomUUIDv7 } from 'node:crypto';
import type { IdGenerator } from '@notifyx/core';

/**
 * UUIDv7 IDs from Node's built-in generator (node:crypto, added in Node 26.1; RFC 9562).
 *
 * The first 48 bits are the current time in milliseconds and the rest are secure random bits.
 * The time prefix is the point: a new row's primary key sorts after the existing ones, so
 * Postgres appends it at the right edge of the B-tree index. A random UUIDv4 lands anywhere in
 * the index, which splits pages and keeps the whole index hot in memory as the table grows.
 *
 * What it does not promise: IDs made in the same millisecond are in random order among
 * themselves, and Node reads a wall clock that can step backwards. So never use ID order as
 * "what happened first"; that is what the created_at columns are for.
 */
export class UuidV7IdGenerator implements IdGenerator {
  newId(): string {
    return randomUUIDv7();
  }
}
