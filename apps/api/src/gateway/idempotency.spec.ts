import type { Request } from 'express';
import { describe, expect, it } from 'vitest';
import { HttpProblem } from '../http/problem.js';
import { readIdempotency } from './idempotency.js';

/** Only the two fields readIdempotency reads; Node lowercases header names. */
function requestWith(keys: string[] | undefined, body: unknown): Request {
  const headersDistinct = keys === undefined ? {} : { 'idempotency-key': keys };
  return { headersDistinct, body } as unknown as Request;
}

const BODY = { to: 'ravi', event: 'order-shipped', payload: { name: 'Ravi', orderId: '42' } };

function problemCodeOf(action: () => unknown): string | undefined {
  try {
    action();
  } catch (error) {
    if (error instanceof HttpProblem) return error.code;
    throw error;
  }
  return undefined;
}

describe('readIdempotency', () => {
  it('returns null without the header: the request is simply not idempotent', () => {
    expect(readIdempotency(requestWith(undefined, BODY))).toBeNull();
  });

  it('returns the key and a SHA-256 fingerprint of the body', () => {
    const record = readIdempotency(requestWith(['order-42-shipped'], BODY));

    expect(record?.key).toBe('order-42-shipped');
    expect(record?.requestFingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it('gives the same fingerprint to the same body with its keys in another order', () => {
    const reordered = {
      payload: { orderId: '42', name: 'Ravi' },
      event: 'order-shipped',
      to: 'ravi',
    };

    const first = readIdempotency(requestWith(['k'], BODY));
    const retry = readIdempotency(requestWith(['k'], reordered));

    expect(retry?.requestFingerprint).toBe(first?.requestFingerprint);
  });

  it('gives a different fingerprint to a body that differs in one value', () => {
    const other = { ...BODY, payload: { ...BODY.payload, orderId: '43' } };

    const first = readIdempotency(requestWith(['k'], BODY));
    const second = readIdempotency(requestWith(['k'], other));

    expect(second?.requestFingerprint).not.toBe(first?.requestFingerprint);
  });

  it('accepts a 255-character key of printable ASCII, spaces included', () => {
    const key = `a b~${'x'.repeat(251)}`;

    expect(readIdempotency(requestWith([key], BODY))?.key).toBe(key);
  });

  it.each([
    ['an empty key', ['']],
    ['a key of 256 characters', ['x'.repeat(256)]],
    ['a key outside ASCII', ['clé']],
    ['a key with a control character', ['a\tb']],
    // Node would have joined these into "a, b" in request.headers.
    ['two Idempotency-Key headers', ['a', 'b']],
  ])('refuses %s with idempotency.invalid_key', (_case, keys) => {
    expect(problemCodeOf(() => readIdempotency(requestWith(keys, BODY)))).toBe(
      'idempotency.invalid_key',
    );
  });

  it('answers 400, not 500, to a body with a lone surrogate, which has no canonical form', () => {
    // What JSON.parse('{"to":"\\ud800"}') produces: valid JSON, invalid Unicode.
    const body = { to: '\ud800' };

    expect(problemCodeOf(() => readIdempotency(requestWith(['k'], body)))).toBe(
      'request.invalid_body',
    );
  });

  it('fingerprints a missing body without failing; validation refuses it afterwards', () => {
    expect(readIdempotency(requestWith(['k'], undefined))?.requestFingerprint).toMatch(
      /^[0-9a-f]{64}$/,
    );
  });
});
