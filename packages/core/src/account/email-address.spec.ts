import { describe, expect, it } from 'vitest';
import { normalizeEmail } from './email-address.js';

describe('normalizeEmail', () => {
  it('treats addresses that differ only in capitals as the same address', () => {
    expect(normalizeEmail('Asha@Acme.COM')).toBe(normalizeEmail('asha@acme.com'));
  });

  it('drops spaces pasted around the address', () => {
    expect(normalizeEmail('  asha@acme.com \n')).toBe('asha@acme.com');
  });
});
