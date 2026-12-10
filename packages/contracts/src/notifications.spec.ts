import { describe, expect, it } from 'vitest';
import { sendNotificationBodySchema } from './notifications.js';
import { PAYLOAD_MAX_DEPTH } from './payload.js';
import { previewTemplateBodySchema } from './templates.js';

/** `levels` arrays nested inside each other, around a number: depth `levels`. */
function nestedArrays(levels: number): unknown {
  return JSON.parse(`${'['.repeat(levels)}1${']'.repeat(levels)}`);
}

const VALID = { to: 'user-42', event: 'order-shipped', payload: { name: 'Asha' } };

describe('sendNotificationBodySchema', () => {
  it('accepts a send and keeps the payload as sent', () => {
    const body = { ...VALID, payload: { name: 'Asha', order: { id: 42, items: ['mug'] } } };

    expect(sendNotificationBodySchema.parse(body)).toEqual(body);
  });

  it('fills in an empty payload when none is sent', () => {
    expect(sendNotificationBodySchema.parse({ to: 'user-42', event: 'password-changed' })).toEqual({
      to: 'user-42',
      event: 'password-changed',
      payload: {},
    });
  });

  it('accepts channels that narrow the send', () => {
    expect(sendNotificationBodySchema.parse({ ...VALID, channels: ['sms'] }).channels).toEqual([
      'sms',
    ]);
  });

  it.each([
    ['an unknown field, which may be a typo', { ...VALID, paylod: {} }],
    [
      'an organizationId: the tenant comes from the API key only',
      { ...VALID, organizationId: 'x' },
    ],
    ['a to that is not an externalId', { ...VALID, to: 'user 42' }],
    ['an event that is not a template key', { ...VALID, event: 'Order-Shipped' }],
    ['a payload that is an array', { ...VALID, payload: ['Asha'] }],
    ['a payload that is a string', { ...VALID, payload: 'Asha' }],
    ['an empty channel list, which would send nothing', { ...VALID, channels: [] }],
    ['a channel listed twice', { ...VALID, channels: ['email', 'email'] }],
    ['an unknown channel', { ...VALID, channels: ['fax'] }],
  ])('rejects %s', (_reason, body) => {
    expect(sendNotificationBodySchema.safeParse(body).success).toBe(false);
  });

  it(`accepts a payload nested exactly ${String(PAYLOAD_MAX_DEPTH)} levels deep`, () => {
    // The payload object is level 1, so the value inside may add the rest.
    const body = { ...VALID, payload: { deep: nestedArrays(PAYLOAD_MAX_DEPTH - 1) } };

    expect(sendNotificationBodySchema.safeParse(body).success).toBe(true);
  });

  it('rejects a payload one level deeper than the limit', () => {
    const body = { ...VALID, payload: { deep: nestedArrays(PAYLOAD_MAX_DEPTH) } };

    expect(sendNotificationBodySchema.safeParse(body).success).toBe(false);
  });

  it('reports a payload deep enough to overflow a recursive check as an issue, not a throw', () => {
    // 40,000 levels made zod 4.6.7's own JSON check throw RangeError (a 500 at the edge).
    const body = { ...VALID, payload: { deep: nestedArrays(40_000) } };

    const result = sendNotificationBodySchema.safeParse(body);

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path)).toEqual([['payload']]);
  });

  it('applies the same depth rule to a preview, so it cannot 500 either', () => {
    const body = { channel: 'sms', body: 'Hi', payload: { deep: nestedArrays(40_000) } };

    expect(previewTemplateBodySchema.safeParse(body).success).toBe(false);
  });
});
