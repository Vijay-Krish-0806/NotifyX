import { describe, expect, it } from 'vitest';
import { isWithinDepth } from './payload.js';

describe('isWithinDepth', () => {
  it('counts a flat value as depth 0 and each object or array as one more level', () => {
    expect(isWithinDepth('text', 0)).toBe(true);
    expect(isWithinDepth({}, 0)).toBe(false);
    expect(isWithinDepth({ a: [1] }, 2)).toBe(true);
    expect(isWithinDepth({ a: [[1]] }, 2)).toBe(false);
  });

  it('measures the deepest branch, not the first', () => {
    expect(isWithinDepth({ shallow: 1, deep: { deeper: { deepest: {} } } }, 3)).toBe(false);
  });
});
