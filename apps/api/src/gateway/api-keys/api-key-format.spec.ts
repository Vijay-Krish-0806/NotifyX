import { describe, expect, it } from 'vitest';
import { generateApiKey, hashApiKey, parseApiKey } from './api-key-format.js';

const KEY_SHAPE = /^nx_live_[0-9A-Za-z]{12}_[0-9A-Za-z]{49}$/;

describe('API key format', () => {
  it('generates nx_live_<12 prefix>_<43 secret + 6 checksum> from letters and digits only', () => {
    const { key, keyPrefix } = generateApiKey();

    expect(key).toMatch(KEY_SHAPE);
    expect(key.startsWith(`${keyPrefix}_`)).toBe(true);
  });

  it('never repeats a key or a prefix (1,000 samples)', () => {
    const keys = Array.from({ length: 1000 }, () => generateApiKey());

    expect(new Set(keys.map((k) => k.key)).size).toBe(1000);
    expect(new Set(keys.map((k) => k.keyPrefix)).size).toBe(1000);
  });

  it('stores a hash that does not contain the key', () => {
    const { key, keyHash } = generateApiKey();

    expect(keyHash).toBe(hashApiKey(key));
    expect(keyHash).not.toContain(key.slice(-49));
  });

  it('reads the prefix back from a generated key', () => {
    const { key, keyPrefix } = generateApiKey();

    expect(parseApiKey(key)).toEqual({ keyPrefix });
  });

  it('catches a one-character typo in the secret with the checksum', () => {
    const { key } = generateApiKey();
    const index = 30; // inside the secret
    const typo = key.slice(0, index) + (key[index] === 'a' ? 'b' : 'a') + key.slice(index + 1);

    expect(parseApiKey(typo)).toBeUndefined();
  });

  it('uses every base62 character about equally often (no modulo bias)', () => {
    const counts = new Map<string, number>();
    for (let i = 0; i < 5000; i += 1) {
      for (const character of generateApiKey().key.slice(21, 64)) {
        counts.set(character, (counts.get(character) ?? 0) + 1);
      }
    }
    // 215,000 secret characters over 62 symbols: about 3,468 each, with random spread of about
    // 1.7%. With `byte % 62`, '0'-'7' would each come up 5/256 of the time instead of 1/62:
    // 21% too often. A ±10% band is ~6 standard deviations wide (no flaky failures) and still
    // far inside 21%.
    const expected = (5000 * 43) / 62;

    expect(counts.size).toBe(62);
    for (const count of counts.values()) {
      expect(Math.abs(count - expected) / expected).toBeLessThan(0.1);
    }
  });

  it.each([
    ['empty', ''],
    // Not a real vendor's format on purpose: a string shaped like another company's live key
    // (Stripe's sk_live_…) is blocked by GitHub push protection, fake or not.
    ['a key with another scheme', `xx_live_notarealkey0_${'0'.repeat(49)}`],
    ['a truncated copy-paste', generateApiKey().key.slice(0, -1)],
    ['a key with a space', ` ${generateApiKey().key}`],
    ['the prefix alone', generateApiKey().keyPrefix],
  ])('rejects %s', (_case, candidate) => {
    expect(parseApiKey(candidate)).toBeUndefined();
  });
});
