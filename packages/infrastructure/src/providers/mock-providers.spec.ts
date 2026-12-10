/**
 * The mock SMS and push providers: success, the documented magic recipients, and the checks a
 * real provider would make. Deterministic, so every case runs once and means it.
 */
import { randomUUID } from 'node:crypto';
import { Channel, type OutboundMessage, toDeliveryId } from '@notifyx/core';
import { describe, expect, it } from 'vitest';
import {
  MOCK_PUSH_RECIPIENTS,
  MOCK_SMS_RECIPIENTS,
  MockPushProvider,
  MockSmsProvider,
} from './mock-providers.js';

function message(channel: Channel, to: string): OutboundMessage {
  return { deliveryId: toDeliveryId(randomUUID()), channel, to, subject: null, body: 'Hi' };
}

const cases = [
  {
    provider: new MockSmsProvider({ from: '+15550109999' }),
    channel: Channel.SMS,
    valid: '+919876543210',
    invalid: ['98765 43210', '+0123', '', '+1555010000a'],
    magic: MOCK_SMS_RECIPIENTS,
  },
  {
    provider: new MockPushProvider({ appId: 'demo-app' }),
    channel: Channel.PUSH,
    valid: 'fcm:token-123',
    invalid: ['', 'two words', 'x'.repeat(4097)],
    magic: MOCK_PUSH_RECIPIENTS,
  },
];

describe.each(cases)('$provider.name', ({ provider, channel, valid, invalid, magic }) => {
  it('succeeds with an id derived from the delivery, the same on a resend', async () => {
    const sent = message(channel, valid);

    const first = await provider.send(sent);
    const resend = await provider.send(sent);

    expect(first).toEqual({ ok: true, providerMessageId: `${provider.name}-${sent.deliveryId}` });
    expect(resend).toEqual(first);
  });

  it('fails permanently for the "rejected" magic recipient', async () => {
    await expect(provider.send(message(channel, magic.REJECTED))).resolves.toMatchObject({
      ok: false,
      retryable: false,
      errorCode: 'mock_rejected',
    });
  });

  it('fails retryably for the "unavailable" magic recipient', async () => {
    await expect(provider.send(message(channel, magic.UNAVAILABLE))).resolves.toMatchObject({
      ok: false,
      retryable: true,
      errorCode: 'mock_unavailable',
    });
  });

  it.each(invalid)('refuses the recipient %j permanently', async (to) => {
    await expect(provider.send(message(channel, to))).resolves.toMatchObject({
      ok: false,
      retryable: false,
      errorCode: 'invalid_recipient',
    });
  });

  it('rejects (does not resolve) a message for another channel: that is a caller bug', async () => {
    await expect(provider.send(message(Channel.EMAIL, valid))).rejects.toThrow(
      `${provider.name} cannot send email messages`,
    );
  });
});
