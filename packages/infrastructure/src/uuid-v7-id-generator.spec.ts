import { describe, expect, it } from 'vitest';
import { UuidV7IdGenerator } from './uuid-v7-id-generator.js';

// Version 7 in the 13th hex digit; RFC variant (binary 10xx, so 8, 9, a or b) in the 17th.
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The millisecond timestamp in an ID's first 48 bits (its first 12 hex digits). */
function timestampOf(id: string): number {
  return Number.parseInt(id.replaceAll('-', '').slice(0, 12), 16);
}

describe('UuidV7IdGenerator', () => {
  const generator = new UuidV7IdGenerator();

  it('makes version 7 UUIDs that start with the current time', () => {
    const before = Date.now();
    const id = generator.newId();
    const after = Date.now();

    expect(id).toMatch(UUID_V7);
    expect(timestampOf(id)).toBeGreaterThanOrEqual(before);
    expect(timestampOf(id)).toBeLessThanOrEqual(after);
  });

  it('sorts an ID made in a later millisecond after an earlier one', () => {
    const earlier = generator.newId();
    const start = Date.now();
    while (Date.now() === start) {
      // Wait for the next millisecond. Within the same one, v7 IDs are in random order.
    }

    const later = generator.newId();

    expect(later > earlier).toBe(true);
  });
});
