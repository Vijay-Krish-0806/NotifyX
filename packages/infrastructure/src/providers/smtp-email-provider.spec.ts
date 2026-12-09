/**
 * The checks SmtpEmailProvider makes before it opens any connection. No server is needed: the
 * host below does not exist, so a test that reached the network would fail with
 * 'connection_failed' instead of the result it expects. The real sends are in
 * smtp-email-provider.integration-spec.ts.
 */
import { randomUUID } from 'node:crypto';
import { Channel, type OutboundMessage, toDeliveryId } from '@notifyx/core';
import { describe, expect, it } from 'vitest';
import { SmtpEmailProvider } from './smtp-email-provider.js';

const settings = { host: 'smtp.invalid', port: 25, secure: false, from: 'app@notifyx.test' };

function email(to: string): OutboundMessage {
  return {
    deliveryId: toDeliveryId(randomUUID()),
    channel: Channel.EMAIL,
    to,
    subject: 'Hello',
    body: '<p>Hi</p>',
  };
}

describe('SmtpEmailProvider before sending', () => {
  it.each([
    ['a list of two', 'a@example.com, b@example.org'],
    ['a list with a semicolon', 'a@example.com;b@example.org'],
    ['a display name', 'Ann <a@example.com>'],
    ['no domain', 'ann'],
    ['a space', 'ann smith@example.com'],
    ['empty', ''],
  ])('refuses %s as the recipient, permanently', async (_case, to) => {
    const provider = new SmtpEmailProvider(settings);

    await expect(provider.send(email(to))).resolves.toEqual({
      ok: false,
      retryable: false,
      errorCode: 'invalid_recipient',
      detail: 'The recipient is not a single plain email address',
    });
  });

  it('throws for a message of another channel (a caller bug, not a failed delivery)', async () => {
    const provider = new SmtpEmailProvider(settings);

    await expect(
      provider.send({ ...email('a@example.com'), channel: Channel.SMS }),
    ).rejects.toThrow('SmtpEmailProvider cannot send sms messages');
  });

  it.each(['Shop <shop@example.com>', 'a@example.com, b@example.com', 'shop'])(
    'refuses %j as the sender when it is built',
    (from) => {
      expect(() => new SmtpEmailProvider({ ...settings, from })).toThrow(
        'SMTP settings: "from" must be a single plain email address',
      );
    },
  );
});
