import { describe, expect, it } from 'vitest';
import { safeNextPath } from './safe-next-path';

describe('safeNextPath', () => {
  it.each(['/status', '/api-keys?page=2', '/'])('keeps the same-site path %s', (path) => {
    expect(safeNextPath(path)).toBe(path);
  });

  it.each([
    ['nothing', null],
    ['an absolute URL to another site', 'https://evil.example/login'],
    ['a protocol-relative URL', '//evil.example/login'],
    ['a backslash trick browsers read as another host', '/\\evil.example'],
    ['a javascript: URL', 'javascript:alert(1)'],
    ['a relative path without a leading slash', 'status'],
  ])('sends %s to the home page instead', (_case, next) => {
    expect(safeNextPath(next)).toBe('/');
  });
});
