import { describe, expect, it } from 'vitest';
import {
  createTemplateBodySchema,
  createTemplateVersionBodySchema,
  previewTemplateBodySchema,
  templateKeySchema,
} from './templates.js';

describe('templateKeySchema', () => {
  it.each(['order-shipped', 'billing.invoice_paid', 'otp', '2fa-code', 'a'])(
    'accepts %s',
    (key) => {
      expect(templateKeySchema.safeParse(key).success).toBe(true);
    },
  );

  it.each([
    ['capitals, which would make two keys for one event', 'Order-Shipped'],
    ['an empty key', ''],
    ['a leading separator', '-shipped'],
    ['a trailing separator', 'shipped.'],
    ['two separators in a row', 'order--shipped'],
    ['a space', 'order shipped'],
    ['a slash', 'orders/shipped'],
    ['more than 100 characters', 'x'.repeat(101)],
  ])('rejects %s', (_reason, key) => {
    expect(templateKeySchema.safeParse(key).success).toBe(false);
  });
});

describe('createTemplateBodySchema', () => {
  it('fills the optional fields with null and trims the subject, not the body', () => {
    const parsed = createTemplateBodySchema.parse({
      key: 'order-shipped',
      channel: 'email',
      subject: '  Your order shipped ',
      body: '  Hi {{name}}\n',
    });

    expect(parsed).toEqual({
      key: 'order-shipped',
      channel: 'email',
      category: null,
      subject: 'Your order shipped',
      body: '  Hi {{name}}\n',
    });
  });

  it('defaults a missing subject to null (core decides if the channel needs one)', () => {
    const parsed = createTemplateBodySchema.parse({ key: 'otp', channel: 'sms', body: 'Code' });

    expect(parsed.subject).toBeNull();
  });

  it.each([
    ['an unknown channel', { channel: 'fax' }],
    ['an unknown field (a typo would silently drop data)', { subjct: 'Hi' }],
    ['a blank body', { body: '   ' }],
    ['a blank subject', { subject: '  ' }],
    ['a category that is not a slug', { category: 'Marketing' }],
    ['a body over 100 000 characters', { body: 'x'.repeat(100_001) }],
  ])('rejects %s', (_reason, change) => {
    const body = { key: 'order-shipped', channel: 'push', body: 'Hi', ...change };

    expect(createTemplateBodySchema.safeParse(body).success).toBe(false);
  });
});

describe('createTemplateVersionBodySchema', () => {
  it('accepts a base version and new content', () => {
    expect(createTemplateVersionBodySchema.parse({ baseVersion: 3, body: 'Hi' })).toEqual({
      baseVersion: 3,
      subject: null,
      body: 'Hi',
    });
  });

  it.each([
    ['no base version', { body: 'Hi' }],
    ['a base version of 0', { baseVersion: 0, body: 'Hi' }],
    ['a fractional base version', { baseVersion: 1.5, body: 'Hi' }],
    ['a base version sent as a string', { baseVersion: '1', body: 'Hi' }],
    ['a key, which cannot change after creation', { baseVersion: 1, body: 'Hi', key: 'other' }],
  ])('rejects %s', (_reason, body) => {
    expect(createTemplateVersionBodySchema.safeParse(body).success).toBe(false);
  });
});

describe('previewTemplateBodySchema', () => {
  it('defaults the payload to an empty object', () => {
    expect(previewTemplateBodySchema.parse({ channel: 'sms', body: 'Hi {{name}}' })).toEqual({
      channel: 'sms',
      subject: null,
      body: 'Hi {{name}}',
      payload: {},
    });
  });

  it('accepts any JSON object as the payload', () => {
    const payload = {
      name: 'Asha',
      order: { id: 'A-42', items: [{ qty: 2 }] },
      vip: true,
      x: null,
    };

    expect(
      previewTemplateBodySchema.parse({ channel: 'push', body: 'Hi', payload }).payload,
    ).toEqual(payload);
  });

  it.each([
    ['a payload that is a list', ['Asha']],
    ['a payload that is a string', 'Asha'],
  ])('rejects %s: variables are looked up by name', (_case, payload) => {
    expect(
      previewTemplateBodySchema.safeParse({ channel: 'push', body: 'Hi', payload }).success,
    ).toBe(false);
  });
});
